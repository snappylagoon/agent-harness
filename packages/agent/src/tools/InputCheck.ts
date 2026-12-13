import Ajv from "ajv";
import Ajv2019 from "ajv/dist/2019";
import Ajv2020 from "ajv/dist/2020";

import { repr } from "@agent-harness/core";

/** Checking a call's input against its tool's JSON schema: the MCP runtime's check, and a hook's modified input's. */

/** A tool's input schema that is not a schema, or refers to what is not there. */
export class BadSchema extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BadSchema";
  }
}

type Problem = { readonly message: string; readonly path: string };
type Validate = (data: unknown) => Problem | null;

const validators = new WeakMap<object, Validate>();

function compile(schema: Record<string, unknown>): Validate {
  // the draft the schema says it is (`$schema`), 2020-12 when it says none
  const declared = typeof schema.$schema === "string" ? schema.$schema : "";
  let ajv: Ajv | Ajv2019 | Ajv2020;
  if (declared.includes("draft-07")) {
    ajv = new Ajv({ strict: false });
  } else if (declared.includes("2019-09")) {
    ajv = new Ajv2019({ strict: false });
  } else if (declared === "" || declared.includes("2020-12")) {
    ajv = new Ajv2020({ strict: false });
  } else {
    throw new BadSchema(`unsupported $schema ${repr(declared)}`);
  }
  let validate: ReturnType<Ajv["compile"]>;
  try {
    validate = ajv.compile(schema);
  } catch (error) {
    // an unresolvable `$ref`, and the like
    throw new BadSchema(`${errorName(error)}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return (data) => {
    if (validate(data)) {
      return null;
    }
    const first = validate.errors?.[0];
    if (first === undefined) {
      return { message: "invalid", path: "" };
    }
    return {
      message: first.message ?? "invalid",
      path: first.instancePath
        .split("/")
        .filter((part) => part !== "")
        .join("."),
    };
  };
}

/** Why `given` does not fit `schema`, or `null` when it does. Throws `BadSchema` when the schema cannot be used. */
export function invalid(schema: Record<string, unknown>, given: Readonly<Record<string, unknown>>): string | null {
  let validate = validators.get(schema);
  if (validate === undefined) {
    validate = compile(schema);
    validators.set(schema, validate);
  }
  const problem = validate({ ...given });
  if (problem === null) {
    return null;
  }
  return `${problem.path === "" ? "" : `${problem.path}: `}${problem.message}`;
}


function errorName(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}
