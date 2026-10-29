export interface AuthenticatedUser {
  id: string;
  username: string;
  email: string;
  role: 'student' | 'admin';
  status: string;
  timezone: string;
  suspended: boolean;
}

declare module 'express-serve-static-core' {
  interface Request {
    user: AuthenticatedUser;
    token: string;
  }
}
