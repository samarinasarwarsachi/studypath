// Everything the guest landing page SAYS or LISTS lives here.
// Edit this file to change text, goals or courses. No need to touch components.

export const TITLE = ['STUDY', 'PATH'];

export const TAGLINE =
  'If it can make Batman study, it can get you through finals. Are you ready to master every topic ?';

export const TEXT = {
  signIn: 'Sign In',
  signUp: 'Sign Up',
  coursesHeading: 'Popular Courses',
};

// icon: an emoji for now. For your Canva icons, put them in src/assets/ and use:
//   import clock from './assets/goal-clock.svg'   ->   icon: clock
// then in Landing.jsx change <span className="gcard__icon">{g.icon}</span>
// to <span className="gcard__icon"><img src={g.icon} alt="" /></span>
export const GOALS = [
  { id: 1, icon: '⏰', label: 'Goal 1' },
  { id: 2, icon: '📱', label: 'Goal 2' },
  { id: 3, icon: '🎯', label: 'Goal 3' },
  { id: 4, icon: '📈', label: 'Goal 4' },
  { id: 5, icon: '🏆', label: 'Goal 5' },
];

// Static for guests: the /courses API needs a login, so visitors can't load real ones.
export const GUEST_COURSES = [
  { id: 1, title: 'Course 1' },
  { id: 2, title: 'Course 2' },
  { id: 3, title: 'Course 3' },
  { id: 4, title: 'Course 4' },
  { id: 5, title: 'Course 5' },
  { id: 6, title: 'Course 6' },
];