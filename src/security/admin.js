export const ADMIN_EMAIL = "leiam.ronquillo@gmail.com";

export function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

export function isAdminEmail(email) {
  return normalizeEmail(email) === ADMIN_EMAIL;
}

export function isAdminUser(user) {
  return !!user && isAdminEmail(user.email);
}
