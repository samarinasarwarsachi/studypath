export type AppDependencies = {
  auth: typeof import('../services/auth.js').authService;
  storage: typeof import('../services/storage.js').storageService;
  publicRows?: typeof import('../db.js').rows;
};

export type PublicRoutesOptions = {
  rows?: typeof import('../db.js').rows;
};
