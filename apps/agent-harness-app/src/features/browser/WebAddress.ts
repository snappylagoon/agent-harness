/** Full desktop browser addresses; deliberately independent of protocol LocalUrl/candidate previews. */
export const BrowserSearch = {Brave:"brave",Google:"google"} as const;
export type BrowserSearch=typeof BrowserSearch[keyof typeof BrowserSearch];
export const BROWSER_SEARCH = {brave:{label:"Brave Search",home:"https://search.brave.com/",search:"https://search.brave.com/search"},google:{label:"Google",home:"https://www.google.com/",search:"https://www.google.com/search"}} as const;
export const BROWSER_SEARCH_URL = BROWSER_SEARCH.brave.search;
export const BROWSER_HOME_URL = BROWSER_SEARCH.brave.home;
export function browserTitle(url:string):string{try{return new URL(url).host||"Browser";}catch{return "Browser";}}
export function webAddress(input: string, searchUrl: string = BROWSER_SEARCH_URL): string {
  const text = input.trim();
  if (!text) throw new Error("Enter an address or search");
  if (/^:?\d{1,5}$/.test(text)) {
    const port=Number(text.replace(/^:/,""));
    if(port<1||port>65535)throw new Error("Use a port from 1 to 65535");
    return `http://localhost:${port}/`;
  }
  const local = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(text);
  const domain = /^[^\s/]+\.[^\s/]+(?:[/?#]|$)/.test(text);
  const hostPort = /^(?:localhost|[\w.-]+\.[\w.-]+):\d+(?:[/?#]|$)/i.test(text);
  if (/^[a-z][a-z\d+.-]*:/i.test(text) && !/^https?:/i.test(text) && !hostPort) throw new Error("Only HTTP and HTTPS pages can open here");
  if(/^https?:/i.test(text)&&!/^https?:\/\//i.test(text))throw new Error("Enter a complete HTTP(S) address");
  const remoteIp = /^\[[a-f\d:]+\](?::\d+)?(?:[/?#]|$)/i.test(text);
  let candidate: string;
  if(/^https?:\/\//i.test(text))candidate=text;
  else if(text.startsWith("//"))candidate=`https:${text}`;
  else if(local)candidate=`http://${text}`;
  else if(domain||remoteIp)candidate=`https://${text}`;
  else {const search=new URL(searchUrl);if(search.protocol!=="https:"||search.username||search.password)throw new Error("Search requires a safe HTTPS endpoint");search.searchParams.set("q",text);return search.href;}
  let url:URL;try{url=new URL(candidate);}catch{throw new Error("Enter a valid HTTP(S) address");}
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Use an HTTP(S) address without embedded credentials");
  return url.href;
}
