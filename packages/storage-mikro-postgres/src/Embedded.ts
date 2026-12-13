/**
 * The `embedded-postgres` server, for the storage tests (tests/bdd/storage/postgres.ts): a real PostgreSQL binary that needs
 * nothing installed globally. It is this package's devDependency, so only a checkout that tests PostgreSQL has it.
 */

export { default } from "embedded-postgres";
