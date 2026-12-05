/** Platform constants of F01 §3.1. Only the operators of the platform change them. */
export const SESSION_UPDATE_AGE_SECONDS = 60;
export const SESSION_IDLE_DEFAULT_MINUTES = 720;
export const SESSION_ABSOLUTE_DEFAULT_HOURS = 720;
export const SESSION_ABSOLUTE_SECONDS = SESSION_ABSOLUTE_DEFAULT_HOURS * 3600;
export const REMEMBER_DEVICE_OFF_IDLE_MINUTES = 120;
export const EMAIL_VERIFY_TTL_SECONDS = 24 * 3600;
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;
export const PASSWORD_HISTORY = 5;
export const MAX_SESSIONS_PER_USER = 50;
export const ACCOUNT_UNLOCK_TTL_SECONDS = 24 * 3600;
export const BREACH_RECHECK_DAYS = 30;
