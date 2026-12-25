/**
 * A signed-in session's cookies: a `Cookie` header, and what YouTube says of it.
 */

/**
 * Who is signed in, as youtube.com shows it.
 */
export type CookieAccount = {
  /**
   * The cookies, with what YouTube replaced as it answered.
   */
  cookie: string;
  /**
   * Which of the cookies' accounts it is (`X-Goog-AuthUser`).
   */
  account_index: number;
  /**
   * The brand channel in use, if any (`X-Goog-PageId`).
   */
  on_behalf_of_user?: string;
  visitor_data?: string;
}

/**
 * Takes the cookies a response replaced: youtube.com's own, never a deletion. YouTube deletes a session's cookies when
 * it answers as signed out, which can be a hiccup of its own.
 * @param cookie - The `Cookie` header in use.
 * @param set_cookies - The response's `Set-Cookie` headers.
 */
export function updateCookie(cookie: string, set_cookies: string[]): string {
  const jar = new Map(cookie.split(';').map((pair) => split(pair)).filter(([ name ]) => name));

  for (const line of set_cookies) {
    const [ pair, ...rest ] = line.split(';');
    const [ name, value ] = split(pair);
    const attributes = new Map(rest.map((attribute) => split(attribute)).map(([ key, text ]) => [ key.toLowerCase(), text ]));

    const domain = attributes.get('domain')?.replace(/^\./, '').toLowerCase();
    const max_age = attributes.get('max-age');
    const expires = Date.parse(attributes.get('expires')?.replace(/-/g, ' ') ?? '');

    const deleted = !value || (max_age ? Number(max_age) <= 0 : expires <= Date.now());

    if (!name || deleted || domain !== 'youtube.com')
      continue;

    jar.set(name, value);
  }

  return Array.from(jar, ([ name, value ]) => `${name}=${value}`).join('; ');
}

/**
 * A response's `Set-Cookie` headers; none in a browser, which keeps them to itself.
 */
export function getSetCookies(response: Response): string[] {
  return response.headers.getSetCookie?.() ?? [];
}

/**
 * Reads who is signed in from one of youtube.com's pages.
 * @param html - The page.
 * @returns undefined when nobody is.
 */
export function parseAccount(html: string): Omit<CookieAccount, 'cookie'> | undefined {
  const read = (key: string) => html.match(new RegExp(`"${key}":"([^"]*)"`))?.[1] || undefined;

  if (!read('USER_SESSION_ID'))
    return undefined;

  // `<channel>||<user>` for a brand channel, `<user>||` for the account's own.
  const [ first, second ] = (read('datasyncId') ?? '').split('||');

  return {
    account_index: parseInt(read('SESSION_INDEX') ?? '') || 0,
    on_behalf_of_user: second ? first : undefined,
    visitor_data: read('VISITOR_DATA')
  };
}

function split(pair: string): [ string, string ] {
  const at = pair.indexOf('=');
  return at < 0 ? [ pair.trim(), '' ] : [ pair.slice(0, at).trim(), pair.slice(at + 1).trim() ];
}
