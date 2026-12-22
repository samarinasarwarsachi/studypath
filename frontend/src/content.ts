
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

/* ---------------------------------------------------------------------
   LANDING PAGE (design "C": Switch on your study light)
   --------------------------------------------------------------------- */
export const HERO = {
  title: 'Switch on your study light',
  lead: 'Courses, questions, books and notes, in one calm place for late-night revision.',
};

export const ABOUT_LABEL = 'About us';
export const FEATURES_HEADING = 'Explore With Us';

export const FEATURES = [
  {
    id: 1,
    icon: 'courses',
    title: 'Courses',
    text: 'Search across curated playlists and build your personal course collection.',
  },
  {
    id: 2,
    icon: 'notes',
    title: 'Notes',
    text: 'Create personal study notes and arrange them by course the way you prefer.',
  },
  {
    id: 3,
    icon: 'books',
    title: 'Books',
    text: 'Upload the books you own into your personal collection and read anytime.',
  },
  {
    id: 4,
    icon: 'research',
    title: 'Research Paper',
    text: 'Read journals, organize papers by topic, and keep your own research notes.',
  },
  {
    id: 5,
    icon: 'assistant',
    title: 'AI Assistant',
    text: 'Get fast, clear study assistance from our AI tutor whenever you need help.',
  },
  {
    id: 6,
    icon: 'messages',
    title: 'Messaging',
    text: 'Connect with study and research mates, chat together, and request resources.',
  },
];