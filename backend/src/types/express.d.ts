export interface AuthenticatedUser {
  id: string;
  username: string;
  email: string;
  role: 'student' | 'admin';
  status: string;
  is_verified: boolean;
  timezone: string;
  suspended: boolean;
}

declare module 'express-serve-static-core' {
  interface Request {
    user: AuthenticatedUser;
    token: string;
  }
}
