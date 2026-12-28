import Ajv from "ajv";
import Ajv2019 from "ajv/dist/2019";
import Ajv2020 from "ajv/dist/2020";

import { repr } from "@agent-harness/core";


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

export type ToolInputValidator = (schema: object) => (input: unknown) => string | undefined;

/** A per-runtime tool input checker: draft-07 by default, all errors, cached per changed schema. */
export function createToolInputValidator(): ToolInputValidator {
  const ajv = new Ajv({ strict: false, allErrors: true });
  const ajv2019 = new Ajv2019({ strict: false, allErrors: true });
  const ajv2020 = new Ajv2020({ strict: false, allErrors: true });
  const cache = new WeakMap<object, { readonly checker: Ajv | Ajv2019 | Ajv2020; readonly validate: ReturnType<Ajv["compile"]> }>();

  const checkerFor = (schema: Record<string, unknown>): Ajv | Ajv2019 | Ajv2020 => {
    const declared = typeof schema.$schema === "string" ? schema.$schema : "";
    if (declared === "" || declared.includes("draft-07")) {
      return ajv;
    }
    if (declared.includes("2019-09")) {
      return ajv2019;
    }
    if (declared.includes("2020-12")) {
      return ajv2020;
    }
    throw new BadSchema(`unsupported $schema '${declared}'`);
  };

  return (schema: object) => {
    let known = cache.get(schema);
    if (known === undefined) {
      const checker = checkerFor(schema as Record<string, unknown>);
      try {
        known = { checker, validate: checker.compile(schema) };
      } catch (error) {
        throw new BadSchema(error instanceof Error ? error.message : String(error));
      }
      cache.set(schema, known);
    }
    const { checker, validate } = known;
    return (input: unknown) => (validate(input) ? undefined : checker.errorsText(validate.errors, { dataVar: "input" }));
  };
}
