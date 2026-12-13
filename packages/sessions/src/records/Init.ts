/**
 * A record is a plain mutable value (the Python dataclasses: the database mapping sets attributes on them). Its
 * constructor function (`newSession(...)`) takes the fields that have no default and any of the others.
 */
export type Init<T, Required extends keyof T> = Pick<T, Required> & Partial<Omit<T, Required>>;
