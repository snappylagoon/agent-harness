/**
 * The file store port and its adapters in one entry, for the `files` seam (`plugin-seams/Files`): one import for the host side.
 * The bodies live in `files/`.
 */
export type { IFileStore } from "./files/FileStore";
export { LocalFileStore } from "./files/Local";
export { MemoryFileStore } from "./files/Memory";
export { S3FileStore } from "./files/S3";
