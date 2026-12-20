declare module "pg" {
  export class Client {
    constructor(config: { connectionString: string; application_name?: string });
    connect(): Promise<void>;
    query(text: string): Promise<unknown>;
    end(): Promise<void>;
    on(event: "error", listener: (error: Error) => void): this;
    on(event: "notification", listener: (message: { channel: string; payload?: string }) => void): this;
    once(event: "end", listener: () => void): this;
  }
}
