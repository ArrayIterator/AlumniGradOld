import { createApp } from "./app";
import { openDatabase } from "./db";

const db = openDatabase(process.env.SQLITE_PATH || "alumnigrad.sqlite");
const fetch = createApp(db, process.env.SITE_URL || "http://localhost:3000");
const socket = process.env.SOCKET_PATH;
const server = socket
  ? Bun.serve({ unix: socket, fetch, maxRequestBodySize: 1024 * 1024 })
  : Bun.serve({ port: Number(process.env.PORT || 3000), fetch, maxRequestBodySize: 1024 * 1024 });
console.log(`AlumniGrad listening on ${socket || server.url}`);
