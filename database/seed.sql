-- StudyPath seed data. Safe to re-run (every insert is idempotent).
-- Model: a COURSE has several PLAYLISTS (YouTube playlists, each by a CREATOR/channel)
--        and a list of related TOPICS. Questions & answers hang off a playlist.
--
-- NOTE: the playlist URLs below are YouTube *playlist-search* links, so every link works and
-- the tests pass, but they are placeholders. Replace each with a real playlist URL
-- (https://www.youtube.com/playlist?list=PL...) once you pick the playlists you want.
-- You can also do that from the admin API: POST /admin/courses/:id/playlists

-- ---------- creators (YouTube channels) ----------
insert into creators (name, channel_url) values
  ('freeCodeCamp.org',            'https://www.youtube.com/@freecodecamp'),
  ('Abdul Bari',                  'https://www.youtube.com/@abdul_bari'),
  ('Neso Academy',                'https://www.youtube.com/@NesoAcademy'),
  ('Gate Smashers',               'https://www.youtube.com/@GateSmashers'),
  ('Jenny''s Lectures CS IT',     'https://www.youtube.com/@JennyslecturesCSIT'),
  ('MIT OpenCourseWare',          'https://www.youtube.com/@mitocw'),
  ('Khan Academy',                'https://www.youtube.com/@khanacademy'),
  ('StatQuest with Josh Starmer', 'https://www.youtube.com/@statquest')
on conflict (name) do nothing;

-- ---------- courses (the six popular tiles; DSA must be first) ----------
insert into courses (title, slug, description, category, is_popular, popular_rank) values
  ('DSA',                         'dsa',                         'Data structures and algorithms: arrays, trees, graphs, sorting, dynamic programming.', 'Computer Science', true, 1),
  ('Operating Systems',           'operating-systems',           'Processes, scheduling, memory management, file systems, synchronization.',            'Computer Science', true, 2),
  ('Database Management Systems', 'database-management-systems', 'Relational model, SQL, normalization, transactions, indexing.',                       'Computer Science', true, 3),
  ('Computer Networks',           'computer-networks',           'Network layers, TCP/IP, routing, application protocols.',                             'Computer Science', true, 4),
  ('Discrete Mathematics',        'discrete-mathematics',        'Logic, sets, relations, counting, graph theory.',                                     'Mathematics',      true, 5),
  ('Probability and Statistics',  'probability-and-statistics',  'Random variables, distributions, expectation, inequalities, hypothesis testing.',     'Mathematics',      true, 6)
on conflict (slug) do update
  set title = excluded.title, description = excluded.description, category = excluded.category,
      is_popular = excluded.is_popular, popular_rank = excluded.popular_rank, is_active = true;

-- ---------- playlists (2 per course, from different creators) ----------
insert into playlists (course_id, creator_id, title, url, lesson_count)
select c.id, cr.id, v.title, v.url, null::int
from (values
  ('dsa', 'Abdul Bari', 'Data Structures and Algorithms',
     'https://www.youtube.com/results?search_query=abdul+bari+data+structures+and+algorithms&sp=EgIQAw%253D%253D'),
  ('dsa', 'freeCodeCamp.org', 'Data Structures Easy to Advanced',
     'https://www.youtube.com/results?search_query=freecodecamp+data+structures+algorithms&sp=EgIQAw%253D%253D'),

  ('operating-systems', 'Neso Academy', 'Operating Systems',
     'https://www.youtube.com/results?search_query=neso+academy+operating+systems&sp=EgIQAw%253D%253D'),
  ('operating-systems', 'Gate Smashers', 'Operating System Full Course',
     'https://www.youtube.com/results?search_query=gate+smashers+operating+system&sp=EgIQAw%253D%253D'),

  ('database-management-systems', 'Gate Smashers', 'DBMS Full Course',
     'https://www.youtube.com/results?search_query=gate+smashers+dbms&sp=EgIQAw%253D%253D'),
  ('database-management-systems', 'Jenny''s Lectures CS IT', 'Database Management System',
     'https://www.youtube.com/results?search_query=jennys+lectures+dbms&sp=EgIQAw%253D%253D'),

  ('computer-networks', 'Neso Academy', 'Computer Networks',
     'https://www.youtube.com/results?search_query=neso+academy+computer+networks&sp=EgIQAw%253D%253D'),
  ('computer-networks', 'Gate Smashers', 'Computer Networks Full Course',
     'https://www.youtube.com/results?search_query=gate+smashers+computer+networks&sp=EgIQAw%253D%253D'),

  ('discrete-mathematics', 'Neso Academy', 'Discrete Mathematics',
     'https://www.youtube.com/results?search_query=neso+academy+discrete+mathematics&sp=EgIQAw%253D%253D'),
  ('discrete-mathematics', 'MIT OpenCourseWare', 'Mathematics for Computer Science',
     'https://www.youtube.com/results?search_query=mit+ocw+mathematics+for+computer+science&sp=EgIQAw%253D%253D'),

  ('probability-and-statistics', 'MIT OpenCourseWare', 'Introduction to Probability',
     'https://www.youtube.com/results?search_query=mit+ocw+introduction+to+probability&sp=EgIQAw%253D%253D'),
  ('probability-and-statistics', 'StatQuest with Josh Starmer', 'Statistics Fundamentals',
     'https://www.youtube.com/results?search_query=statquest+statistics+fundamentals&sp=EgIQAw%253D%253D'),
  ('probability-and-statistics', 'Khan Academy', 'Statistics and Probability',
     'https://www.youtube.com/results?search_query=khan+academy+statistics+and+probability&sp=EgIQAw%253D%253D')
) as v(course_slug, creator, title, url)
join courses  c  on c.slug  = v.course_slug
join creators cr on cr.name = v.creator
on conflict (course_id, url) do nothing;

-- ---------- related topics ----------
insert into course_topics (course_id, name, sort_order)
select c.id, v.name, v.ord
from (values
  ('dsa', 'Arrays and Linked Lists', 1), ('dsa', 'Stacks and Queues', 2), ('dsa', 'Trees and Graphs', 3),
  ('dsa', 'Sorting and Searching', 4),   ('dsa', 'Dynamic Programming', 5),

  ('operating-systems', 'Process Scheduling', 1), ('operating-systems', 'Deadlocks', 2),
  ('operating-systems', 'Virtual Memory', 3),     ('operating-systems', 'File Systems', 4),

  ('database-management-systems', 'ER Model', 1), ('database-management-systems', 'SQL', 2),
  ('database-management-systems', 'Normalization', 3), ('database-management-systems', 'Transactions', 4),

  ('computer-networks', 'OSI and TCP/IP Models', 1), ('computer-networks', 'Routing', 2),
  ('computer-networks', 'Transport Layer', 3),       ('computer-networks', 'HTTP and DNS', 4),

  ('discrete-mathematics', 'Propositional Logic', 1), ('discrete-mathematics', 'Sets and Relations', 2),
  ('discrete-mathematics', 'Combinatorics', 3),       ('discrete-mathematics', 'Graph Theory', 4),

  ('probability-and-statistics', 'Bayes Theorem', 1),        ('probability-and-statistics', 'Random Variables', 2),
  ('probability-and-statistics', 'Expectation and Variance', 3), ('probability-and-statistics', 'Tchebysheff Theorem', 4),
  ('probability-and-statistics', 'Hypothesis Testing', 5)
) as v(course_slug, name, ord)
join courses c on c.slug = v.course_slug
on conflict (course_id, name) do nothing;

-- ---------- research fields (Research section of the app) ----------
insert into research_fields (name) values
  ('AI/ML'), ('Cyber Security'), ('Data Science'), ('Software Engineering'),
  ('Computer Networks'), ('Robotics'), ('Bioinformatics'), ('Human-Computer Interaction')
on conflict (name) do nothing;