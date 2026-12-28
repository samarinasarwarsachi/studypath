// Folders the student names, each holding any number of saved playlists.
import { Router } from 'express';
import { one, rows, query } from '../db.js';
import { wrap, notFound, HttpError } from '../middleware/errors.js';
import { limit, byUser } from '../middleware/limits.js';
import * as v from '../middleware/validate.js';

export default function playlistFolderRoutes() {
  const r = Router();

  const ownFolder = async (id: number, userId: string) => {
    if (!(await one('select 1 from playlist_folders where id = $1 and user_id = $2', [id, userId]))) notFound('Folder');
  };
  // A course stays in "My Courses" only while one of its playlists is in a folder.
  const dropUnusedCourses = (userId: string, courseIds: number[]) => query(
    `delete from user_courses uc where uc.user_id = $1 and uc.course_id = any($2::bigint[])
        and not exists (select 1 from playlist_folder_items i
                          join playlist_folders f on f.id = i.folder_id
                          join playlists p on p.id = i.playlist_id
                         where f.user_id = $1 and p.course_id = uc.course_id)`, [userId, courseIds]);

  r.get('/playlist-folders', wrap(async (req, res) => {
    const [folders, items] = await Promise.all([
      rows('select id, name from playlist_folders where user_id = $1 order by lower(name)', [req.user.id]),
      rows(`select i.folder_id, p.id, p.course_id, p.title, p.thumbnail_url, p.view_count, c.name as creator,
                   i.is_favorite
              from playlist_folder_items i
              join playlist_folders f on f.id = i.folder_id
              join playlists p on p.id = i.playlist_id
              join creators c on c.id = p.creator_id
             where f.user_id = $1 order by i.added_at, p.id`, [req.user.id]),
    ]);
    res.json(folders.map((f) => ({ ...f, playlists: items.filter((i) => i.folder_id === f.id) })));
  }));

  r.post('/playlist-folders', limit({ max: 60, key: byUser }), wrap(async (req, res) => {
    const name = v.str(req.body?.name, { name: 'Folder name', min: 1, max: 60 }).trim();
    if (!name) throw new HttpError(400, 'Folder name is required', 'BAD_REQUEST');
    const made = await one(
      `insert into playlist_folders(user_id, name) values ($1,$2)
       on conflict (user_id, lower(name)) do nothing returning id, name`, [req.user.id, name]);
    if (!made) throw new HttpError(409, 'You already have a folder with this name', 'FOLDER_EXISTS');
    res.status(201).json(made);
  }));

  r.delete('/playlist-folders/:id', wrap(async (req, res) => {
    const id = v.id(req.params.id);
    await ownFolder(id, req.user.id);
    const courses = await rows(
      `select distinct p.course_id from playlist_folder_items i join playlists p on p.id = i.playlist_id
        where i.folder_id = $1`, [id]);
    await query('delete from playlist_folders where id = $1', [id]);
    await dropUnusedCourses(req.user.id, courses.map((c) => c.course_id));
    res.json({ ok: true });
  }));

  r.put('/playlist-folders/:id/playlists/:playlistId', wrap(async (req, res) => {
    const id = v.id(req.params.id);
    const playlistId = v.id(req.params.playlistId);
    await ownFolder(id, req.user.id);
    const playlist = await one('select course_id from playlists where id = $1 and youtube_playlist_id is not null', [playlistId]);
    if (!playlist) notFound('Playlist');
    await query('insert into playlist_folder_items(folder_id, playlist_id) values ($1,$2) on conflict do nothing', [id, playlistId]);
    await query('insert into user_courses(user_id, course_id) values ($1,$2) on conflict do nothing', [req.user.id, playlist.course_id]);
    res.json({ ok: true });
  }));

  r.patch('/playlist-folders/:id/playlists/:playlistId', wrap(async (req, res) => {
    const id = v.id(req.params.id);
    const playlistId = v.id(req.params.playlistId);
    await ownFolder(id, req.user.id);
    const done = await query('update playlist_folder_items set is_favorite = $3 where folder_id = $1 and playlist_id = $2',
      [id, playlistId, req.body?.favorite === true]);
    if (!done.rowCount) notFound('Playlist');
    res.json({ ok: true });
  }));

  r.delete('/playlist-folders/:id/playlists/:playlistId', wrap(async (req, res) => {
    const id = v.id(req.params.id);
    const playlistId = v.id(req.params.playlistId);
    await ownFolder(id, req.user.id);
    await query('delete from playlist_folder_items where folder_id = $1 and playlist_id = $2', [id, playlistId]);
    const playlist = await one('select course_id from playlists where id = $1', [playlistId]);
    if (playlist) await dropUnusedCourses(req.user.id, [playlist.course_id]);
    res.json({ ok: true });
  }));

  return r;
}
