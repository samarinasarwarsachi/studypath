
// Everything the guest landing page SAYS or LISTS lives here.
// Edit this file to change text, goals or courses. No need to touch components.

export const TITLE = ['STUDY', 'PATH'];

export const TAGLINE =
  'If it can make Batman study, it can get you through finals. Are you ready to master every topic?';

export const TEXT = {
  signIn: 'Sign In',
  signUp: 'Sign Up',
  coursesHeading: 'Popular Courses',
};

export const GOALS = [
  { id: 1, icon: '🏆', label: 'Trophy' },
  { id: 2, icon: '📝', label: 'Assignments' },
  { id: 3, icon: '🎯', label: 'Targets' },
  { id: 4, icon: '📊', label: 'Analytics' },
  { id: 5, icon: '🎖️', label: 'Achievements' },
  { id: 6, icon: '⏰', label: 'Schedule' },
  { id: 7, icon: '📱', label: 'Smart Study' },
  { id: 8, icon: '🎓', label: 'Graduation' },
];

// Static for guests: the /courses API needs a login,
// so visitors can't load real courses.
export const GUEST_COURSES = [
  { id: 1, title: 'Course 1' },
  { id: 2, title: 'Course 2' },
  { id: 3, title: 'Course 3' },
  { id: 4, title: 'Course 4' },
  { id: 5, title: 'Course 5' },
  { id: 6, title: 'Course 6' },
];
