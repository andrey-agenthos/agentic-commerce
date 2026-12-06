// The CSRF token of the dashboard session lives in memory only (06 AU-13): sign-in returns it and
// every write sends it back as `X-CSRF-Token`.
let current: string | undefined;

export const csrfStore = {
  get: (): string | undefined => current,
  set: (token: string | undefined): void => {
    current = token;
  },
};
