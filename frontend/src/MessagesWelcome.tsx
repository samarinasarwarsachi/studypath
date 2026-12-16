// PATH: StudyPath/frontend/src/MessagesWelcome.tsx  (new file)
import React from 'react';
import { Icon } from './icons';

/** What the right-hand side of Messages shows when no chat is open: your study network at a glance. */
export function MessagesWelcome({
  received, onReview,
}: {
  received: number;
  onReview: () => void;
}) {
  const moveScene = (event: React.PointerEvent<HTMLDivElement>) => {
    if (
      event.pointerType === 'touch' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - bounds.left) / bounds.width - 0.5) * 2;
    const y = ((event.clientY - bounds.top) / bounds.height - 0.5) * 2;
    const style = event.currentTarget.style;
    style.setProperty('--tilt-x', `${-y * 7}deg`);
    style.setProperty('--tilt-y', `${x * 7}deg`);
    style.setProperty('--book-x', `${-x * 12}px`);
    style.setProperty('--book-y', `${-y * 9}px`);
    style.setProperty('--people-x', `${x * 10}px`);
    style.setProperty('--people-y', `${y * 8}px`);
    style.setProperty('--glow-x', `${x * 14}px`);
    style.setProperty('--glow-y', `${y * 10}px`);
  };
  const resetScene = (event: React.PointerEvent<HTMLDivElement>) => {
    ['--tilt-x', '--tilt-y', '--book-x', '--book-y', '--people-x', '--people-y', '--glow-x', '--glow-y']
      .forEach((property) => event.currentTarget.style.removeProperty(property));
  };

  return (
    <div className="m-welcome">
      <section className="m-hero" aria-labelledby="messages-welcome-title">
        <div
          className="m-welcome__scene"
          aria-hidden="true"
          onPointerMove={moveScene}
          onPointerLeave={resetScene}
        >
          <div className="m-welcome__orbit" />
          <div className="m-welcome__float m-welcome__float--book"><Icon n="book" s={30} /></div>
          <div className="m-welcome__float m-welcome__float--people"><Icon n="users" s={29} /></div>
          <div className="m-welcome__spark m-welcome__spark--one"><Icon n="star" s={17} /></div>
          <div className="m-welcome__spark m-welcome__spark--two"><Icon n="star" s={13} /></div>
          <div className="m-welcome__chat-card">
            <div className="m-welcome__chat-head">
              <span className="m-welcome__avatar"><Icon n="users" s={21} /></span>
              <div><b>Study partners</b><small>Ideas are better shared</small></div>
              <span className="m-welcome__online" />
            </div>
            <div className="m-welcome__chat-line">
              <span className="m-welcome__bubble">Study session?</span>
            </div>
            <div className="m-welcome__chat-line m-welcome__chat-line--out">
              <span className="m-welcome__bubble m-welcome__bubble--out">Count me in!</span>
            </div>
            <div className="m-welcome__typing"><i /><i /><i /></div>
          </div>
        </div>
        <h2 id="messages-welcome-title">Study together</h2>
        <p>Find your people, share what you know, and make progress together.</p>
      </section>

      {received > 0 && (
        <button className="m-welcome__alert" onClick={onReview}>
          <b>{received} request{received === 1 ? '' : 's'} need{received === 1 ? 's' : ''} your answer</b>
          <span>Review</span>
        </button>
      )}
    </div>
  );
}