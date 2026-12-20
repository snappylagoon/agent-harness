import { z } from "zod";


export const Id = z.string().min(1);

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

export const Timestamp = z
  .string()
  .refine((value) => ISO_UTC.test(value) && !Number.isNaN(Date.parse(value)), "not an ISO 8601 UTC timestamp")
  .meta({ format: "date-time" });

export const DateOnly = z
  .string()
  .refine((value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)), "not a YYYY-MM-DD date")
  .meta({ format: "date" });

export const Money = z.string().meta({ description: "A decimal string, for example 0.0123" });

export const Count = z.number().int().min(0);

export const OpenMap = z.record(z.string(), z.unknown());

export const StringMap = z.record(z.string(), z.string());

export const IsoInstant = Timestamp;
