declare module 'hono' {
  export class Hono {
    constructor();
    post(path: string, ...handlers: any[]): this;
    get(path: string, ...handlers: any[]): this;
    put(path: string, ...handlers: any[]): this;
    delete(path: string, ...handlers: any[]): this;
    request(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  }
}
