import { customAlphabet } from "nanoid";
const nano = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyz", 16);
export const makeId = (prefix = "") => prefix ? `${prefix}_${nano()}` : nano();
