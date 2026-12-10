import { MongoClient } from "mongodb";
import { config } from "./env.js";

let client;
let db;

export async function connectDb() {
  if (db) return db;
  if (!config.mongoUri) {
    throw new Error("MONGODB_URI is not configured. Set it in BACKEND_MACHINE/.env");
  }
  client = new MongoClient(config.mongoUri, {
    maxPoolSize: 10,
    minPoolSize: 0,
    serverSelectionTimeoutMS: 8000,
    connectTimeoutMS: 8000,
    socketTimeoutMS: 20000,
    maxIdleTimeMS: 30000,
  });
  await client.connect();
  db = client.db(config.mongoDb);
  await ensureIndexes(db);
  return db;
}

export function getDb() {
  if (!db) throw new Error("Database not connected");
  return db;
}

export function getClient() {
  return client;
}

export async function closeDb() {
  if (client) await client.close();
  client = undefined;
  db = undefined;
}

async function ensureIndexes(database) {
  await Promise.all([
    database.collection("users").createIndex({ email: 1 }, { unique: true }),
    database.collection("sessions").createIndex({ tokenHash: 1 }, { unique: true }),
    database.collection("sessions").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    database.collection("sessions").createIndex({ userId: 1, createdAt: -1 }),
    database.collection("passwordResets").createIndex({ tokenHash: 1 }),
    database.collection("passwordResets").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    database.collection("projects").createIndex({ ownerId: 1, updatedAt: -1 }),
    database.collection("projects").createIndex({ ownerId: 1, name: 1 }),
    database.collection("projectFiles").createIndex({ projectId: 1, path: 1 }, { unique: true }),
    database.collection("projectFiles").createIndex({ projectId: 1, updatedAt: -1 }),
    database.collection("executions").createIndex({ userId: 1, createdAt: -1 }),
    database.collection("executions").createIndex({ projectId: 1, createdAt: -1 }),
    database.collection("executions").createIndex({ status: 1, createdAt: -1 }),
    database.collection("executionLogs").createIndex({ executionId: 1, seq: 1 }),
    database.collection("executionLogs").createIndex({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 7 }),
    database.collection("executors").createIndex({ name: 1 }),
    database.collection("executors").createIndex({ enabled: 1, status: 1 }),
    database.collection("githubConnections").createIndex({ userId: 1 }, { unique: true }),
    database.collection("userSettings").createIndex({ userId: 1 }, { unique: true }),
  ]);
}
