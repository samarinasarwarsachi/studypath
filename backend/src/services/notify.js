/** Insert an in-app notification (FR-40). `db` may be the pool helpers or a transaction `t`. */
export const notify = (db, { userId, actorId = null, type, message, requestId = null, messageId = null, questionId = null, answerId = null }) =>
  db.query(
    `insert into notifications(user_id, actor_id, type, message, request_id, message_id, question_id, answer_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [userId, actorId, type, message, requestId, messageId, questionId, answerId],
  );

/** Chat bursts must not flood the bell: one unread "new message" notification per sender is enough. */
export const notifyNewMessage = (db, { userId, actorId, messageId, username }) =>
  db.query(
    `insert into notifications(user_id, actor_id, type, message, message_id)
     select $1, $2, 'new_message', $4, $3
      where not exists (select 1 from notifications
                         where user_id = $1 and actor_id = $2 and type = 'new_message' and not is_read)`,
    [userId, actorId, messageId, `${username} has sent you a message`],
  );
