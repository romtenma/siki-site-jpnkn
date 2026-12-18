// Siki site plugin for BBS.JPNKN.COM (bbs.jpnkn.com), a 2ch-compatible board.
//
//   https://bbs.jpnkn.com/<board>/                           → board
//   https://bbs.jpnkn.com/test/read.cgi/<board>/<key>/[<n>]  → thread [post n]
//   https://bbs.jpnkn.com/<board>/dat/<key>.dat              → thread
//
// References use the same server, board and key as the built-in interpreter, so its logs
// (site jpnkn.com) continue.
//
// Reading: SETTING.TXT, subject.txt and dat/<key>.dat in Shift_JIS, as Siki's built-in
// 2ch reading did. A thread is updated by a range request from the dat's stored byte
// length, kept in ThreadPage.cursor: the byte before it must be the newline that ended the
// last stored post, or the dat was rewritten and is read again whole.
// Writing: /test/bbs.cgi in Shift_JIS with the fields Siki's built-in 2ch writing sent.
// See docs/Site_Plugin_2ch_Compatible_Plan.md in the Siki repository.

import type {
  ArchivePage, BoardInfo, BoardRef, FetchResult, Post, PostContext, PostDraft, PostResult, SiteContext,
  SitePlugin, SiteRef, ThreadDraft, ThreadFetchOptions, ThreadPage, ThreadRef, ThreadRow,
} from '@romtenma/siki-site-plugin-sdk'

export const HOST = 'bbs.jpnkn.com'
const ENCODING = 'cp932'

const BOARD_RE = /^[A-Za-z0-9_]{1,64}$/
/** Path names that are not boards. */
const NOT_BOARDS = new Set(['test'])
const KEY_RE = /^\d{9,10}$/

const boardOk = (board: string) => BOARD_RE.test(board) && !NOT_BOARDS.has(board.toLowerCase())
const refOk = (ref: SiteRef) => ref.host === HOST && boardOk(ref.board) && (ref.type === 'board' || KEY_RE.test(ref.threadkey))

export const boardUrl = (board: string) => `https://${HOST}/${board}/`
export const threadUrl = (board: string, key: string, res?: number) => `https://${HOST}/test/read.cgi/${board}/${key}/${res ? res : ''}`
export const datUrl = (board: string, key: string) => `https://${HOST}/${board}/dat/${key}.dat`
/** Where Siki's built-in 2ch reading looked for a dat that dat/ no longer serves. */
export const kakoUrl = (board: string, key: string) => `https://${HOST}/${board}/kako/${key.slice(0, 4)}/${key.slice(0, 5)}/${key}.dat`
export const writeUrl = () => `https://${HOST}/test/bbs.cgi`

const decodeEntities = (s: string) => s
  .replace(/&#(\d+);/g, (all, n) => safeCodePoint(Number(n)) ?? all)
  .replace(/&#x([0-9a-f]+);/gi, (all, n) => safeCodePoint(parseInt(n, 16)) ?? all)
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&')

function safeCodePoint(n: number): string | undefined {
  return Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : undefined
}

/** Plain text of an HTML fragment, on one line. */
export const plainText = (html: string) => decodeEntities(html.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim()

/** The user agent Siki's built-in interpreter read with (bbs_ua), naming this plugin. */
const readHeaders = (ctx: SiteContext, extra: Record<string, string> = {}) =>
  ({ 'user-agent': `Monazilla/1.00 SikiSP/${ctx.plugin.version}`, ...extra })

function fetchText(ctx: SiteContext, url: string, headers?: Record<string, string>): Promise<FetchResult> {
  return ctx.fetch(url, { encoding: ENCODING, headers: readHeaders(ctx, headers) })
}

/** SETTING.TXT as key/value pairs, entities decoded as the built-in did. */
export function parseSetting(text: string): Record<string, string> {
  const setting: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9_]+)=(.*)$/)
    if (m) setting[m[1]] = decodeEntities(m[2]).trim()
  }
  return setting
}

/** subject.txt: <key>.dat<>title (count). */
export function parseSubject(text: string): ThreadRow[] {
  const rows: ThreadRow[] = []
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^(\d{9,10})\.dat<>(.*?)\s*\((\d+)\)\s*$/)
    if (!m) continue
    const title = plainText(m[2])
    if (!title) continue
    rows.push({ threadkey: m[1], title, resCount: Number(m[3]), createdAt: Number(m[1]) * 1000 })
  }
  return rows
}

/**
 * The posts of dat text whose first line is post `from`. Applies the built-in's datify
 * (&#039; and &#032; back to characters) and drops U+FFFD, which stands for bytes the
 * site wrote that are not Shift_JIS, from bodies as the built-in did.
 */
export function parseDat(text: string, from = 1): { posts: Post[], title?: string } {
  const lines = text.replace(/\r/g, '').split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  const posts: Post[] = []
  let title: string | undefined
  lines.forEach((raw, i) => {
    const line = raw.replace(/&#0*39;/g, "'").replace(/&#0*32;/g, ' ')
    const [name = '', mail = '', dateid = '', body = '', subject] = line.split('<>')
    const num = from + i
    if (num === 1 && subject) title = plainText(subject) || undefined
    posts.push({ num, name, mail, dateText: dateid, body: body.replace(/�/g, '') })
  })
  return { posts, ...(title ? { title } : {}) }
}

/** ThreadPage.cursor: the dat's byte length and the posts it held. */
export type DatCursor = { bytes: number, posts: number }
export const formatCursor = (c: DatCursor) => `${c.bytes}:${c.posts}`
export function parseCursor(cursor: string | undefined): DatCursor | undefined {
  const m = cursor?.match(/^(\d{1,12}):(\d{1,7})$/)
  return m ? { bytes: Number(m[1]), posts: Number(m[2]) } : undefined
}

const header = (res: FetchResult, name: string) => {
  const key = Object.keys(res.headers || {}).find(k => k.toLowerCase() === name)
  return key === undefined ? undefined : String(res.headers[key])
}

/** The whole dat's byte length: Content-Range's total, or the length of an uncompressed 200. */
export function datBytes(res: FetchResult): number | undefined {
  const total = header(res, 'content-range')?.match(/\/(\d+)\s*$/)?.[1]
  if (total) return Number(total)
  const encoding = header(res, 'content-encoding')
  const length = header(res, 'content-length')
  if (res.status === 200 && length && /^\d+$/.test(length) && (!encoding || encoding === 'identity')) return Number(length)
  return undefined
}

/** A dat read whole; the cursor is cleared when its length is unknown or a post is cut. */
function wholeDat(res: FetchResult): ThreadPage {
  const { posts, title } = parseDat(res.text)
  const bytes = datBytes(res)
  const complete = res.text.endsWith('\n')
  return { posts, ...(title ? { title } : {}), cursor: bytes !== undefined && complete ? formatCursor({ bytes, posts: posts.length }) : '' }
}

async function readWhole(ref: ThreadRef, opts: ThreadFetchOptions, ctx: SiteContext): Promise<ThreadPage> {
  // bytes=0- makes the site answer uncompressed with the length in Content-Range.
  const res = await fetchText(ctx, datUrl(ref.board, ref.threadkey), { range: 'bytes=0-' })
  if (res.status === 200 || res.status === 206) {
    const page = wholeDat(res)
    if (page.posts.length) return page
    throw ctx.errors.notFound()
  }
  if (res.status !== 404) throw new Error(`HTTP ${res.status}`)
  const kako = await fetchText(ctx, kakoUrl(ref.board, ref.threadkey))
  if (kako.status === 200 && kako.text) {
    const { posts, title } = parseDat(kako.text)
    if (posts.length) return { posts, ...(title ? { title } : {}), archived: true, cursor: '' }
  }
  throw opts.knownCount > 0 ? ctx.errors.gone() : ctx.errors.notFound()
}

/**
 * The posts after the stored ones, read from the byte before the stored length. Undefined
 * when the dat must be read whole: it was rewritten (that byte is not a newline), shrank,
 * or the site ignored the range.
 */
async function readRest(ref: ThreadRef, cursor: DatCursor, ctx: SiteContext): Promise<ThreadPage | undefined> {
  const res = await fetchText(ctx, datUrl(ref.board, ref.threadkey), { range: `bytes=${cursor.bytes - 1}-` })
  // The site answers 304 to a range at or past the end.
  if (res.status === 304) throw ctx.errors.unchanged()
  if (res.status !== 206 || !res.text.startsWith('\n')) return undefined
  const rest = res.text.slice(1)
  if (!rest) throw ctx.errors.unchanged()
  const { posts } = parseDat(rest, cursor.posts + 1)
  const bytes = datBytes(res)
  const complete = rest.endsWith('\n')
  return { posts, cursor: bytes !== undefined && complete ? formatCursor({ bytes, posts: cursor.posts + posts.length }) : '' }
}

/** kako.html: the board's past-log warehouse, read as the built-in read it. */
export function parseKako(html: string, board: string): ThreadRow[] {
  const threads: ThreadRow[] = []
  const seen = new Set<string>()
  for (const [row] of html.matchAll(/<tr\b[\s\S]*?<\/tr>/gi)) {
    const a = row.match(/<a[^>]+href\s*=\s*["']([^"']*\/test\/read\.cgi\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/i)
    if (!a) continue
    const t = a[1].match(/\/test\/read\.cgi\/([^/]+)\/(\d{9,10})/)
    if (!t || t[1] !== board || seen.has(t[2])) continue
    const title = plainText(a[2])
    if (!title) continue
    const tail = row.slice(row.indexOf('</a>') + 4)
    const count = tail.match(/<td[^>]*>\s*(\d{1,5})\s*<\/td>/i) ?? plainText(tail).match(/\((\d+)\)/) ?? plainText(tail).match(/\b(\d{1,5})\b/)
    threads.push({ threadkey: t[2], title, resCount: count ? Number(count[1]) : 0 })
    seen.add(t[2])
  }
  return threads
}

/** Characters Siki's built-in 2ch writing sent as &#12316; (make_escaped_query). */
const waveDash = (s: string) => s.replace(/[〜～]/g, '&#12316;')

/** The fields bbs.cgi receives, in the order Siki's built-in 2ch writing sent them. */
export function postForm(draft: PostDraft, target: { board: string, threadkey?: string, subject?: string }, now = Date.now()): Record<string, string> {
  const form: Record<string, string> = {
    submit: target.threadkey ? '書き込む' : '新規スレッド作成',
    // As the built-in: a time 50 to 80 seconds back.
    time: String(Math.floor(now / 1000 - (50 + Math.random() * 30))),
    bbs: target.board,
  }
  if (target.threadkey) form.key = target.threadkey
  form.FROM = waveDash(draft.name)
  form.mail = waveDash(draft.mail)
  form.MESSAGE = waveDash(draft.message)
  if (target.subject !== undefined) form.subject = waveDash(target.subject)
  return form
}

/** The headers Siki's built-in 2ch writing sent with a post. */
export const postHeaders = (referer: string): Record<string, string> => ({
  referer,
  'content-type': 'application/x-www-form-urlencoded',
  accept: '*/*',
  'upgrade-insecure-requests': '1',
})

export type PostAnswer = PostResult & {
  /** Hidden fields the site's confirmation page asks to send with the next post. */
  confirmFields?: Record<string, string>
}

const isSiteUrl = (url: string) => {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && (u.hostname === 'jpnkn.com' || u.hostname.endsWith('.jpnkn.com'))
  } catch {
    return false
  }
}

/** bbs.cgi's answer, read as Siki's built-in 2ch writing and the built-in jpnkn read it. */
export function readAnswer(res: FetchResult): PostAnswer {
  const body = res.text ?? ''
  if (/<title>[^<]*書き(?:こ|込)み(?:ました。?|終了|完了)[^<]*<\/title>/i.test(body) || /<body>書きこみが終わりました。/i.test(body)) {
    const num = Number(header(res, 'x-resnum'))
    return Number.isInteger(num) && num >= 1 ? { status: 'posted', num } : { status: 'posted' }
  }
  const bodyText = plainText(body.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1] ?? '')
  // The built-in jpnkn: an authentication URL to open before posting again.
  const auth = body.match(/認証URL：<a href="(https[^"]+)"/)
  if (auth) {
    const url = decodeEntities(auth[1])
    const text = bodyText || plainText(body)
    return { status: 'confirm', message: text.includes(url) ? text : `${text}\n${url}` }
  }
  if (body === '') return { status: 'error', message: '書き込みの応答が空でした' }
  if (/<title>[^<]*書き込み確認[^<]*<\/title>/i.test(body)) {
    const confirmFields: Record<string, string> = {}
    if (/<!-- 2ch_X:cookie -->/.test(body)) {
      for (const m of body.matchAll(/<input type=hidden name=['"]?(\w+)['"]? value=['"]?(\w+)['"]?.*?>/g)) confirmFields[m[1]] = m[2]
    }
    return { status: 'confirm', message: bodyText || '書き込み確認', confirmFields }
  }
  const error = body.match(/<title>(ERROR[^<>]+)/i)?.[1]
    ?? body.match(/<font[^>]*><b[^>]*>(?:ＥＲＲＯＲ：|ERROR:)\s?([\s\S]+?)<\/b>/i)?.[1]
    ?? body.match(/<!--\s*2ch_X:error(.*?) -->([^<]*)/i)?.slice(1).find(s => s && s.trim())
  if (/^https?:\/\/\S+$/.test(body.trim())) {
    const url = body.trim()
    return isSiteUrl(url) ? { status: 'browser', url } : { status: 'error', message: url }
  }
  if (bodyText && /認証|同意/.test(bodyText)) return { status: 'confirm', message: bodyText }
  const message = bodyText || (error ? plainText(error) : '') || plainText(body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '')
    || (body.length < 100 ? plainText(body) : '')
  return { status: 'error', message: message || `書き込めませんでした（HTTP ${res.status}）` }
}

const CONFIRM_KEY = `confirm:${HOST}`

async function send(ctx: PostContext, referer: string, form: Record<string, string>, confirmed: boolean): Promise<PostResult> {
  if (confirmed) {
    const extra = await ctx.store.get<Record<string, string>>(CONFIRM_KEY)
    if (extra) Object.assign(form, extra)
  }
  const res = await ctx.send(writeUrl(), { method: 'POST', headers: postHeaders(referer), body: form, encoding: ENCODING })
  const { confirmFields, ...result } = readAnswer(res)
  if (result.status === 'confirm' && confirmFields && Object.keys(confirmFields).length) await ctx.store.set(CONFIRM_KEY, confirmFields)
  else if (result.status === 'posted') await ctx.store.delete(CONFIRM_KEY)
  if (result.status === 'error') ctx.log.info(`bbs.cgi answered HTTP ${res.status}: ${result.message}`)
  return result
}

const plugin: SitePlugin = {
  resolveUrl(url: URL): SiteRef | null {
    if (url.hostname.toLowerCase() !== HOST || !/^https?:$/.test(url.protocol)) return null
    const path = url.pathname
    const read = path.match(/^\/test\/read\.cgi\/([^/]+)\/(\d{9,10})(?:\/(.*))?$/)
    if (read) {
      const [, board, threadkey, rest] = read
      if (!boardOk(board)) return null
      // …/5, …/5-10, …/5n name post 5; l50 and -100 name no single post.
      const n = Number(rest?.match(/^(\d+)(?:[-n,]|$)/)?.[1] ?? 0)
      return { type: 'thread', host: HOST, board, threadkey, ...(n >= 1 ? { res: n } : {}) }
    }
    const dat = path.match(/^\/([^/]+)\/(?:dat|kako\/\d{4}\/\d{5})\/(\d{9,10})\.dat$/)
    if (dat) return boardOk(dat[1]) ? { type: 'thread', host: HOST, board: dat[1], threadkey: dat[2] } : null
    const board = path.match(/^\/([^/]+)\/?(?:index\.html?|subback\.html)?$/)
    if (board && boardOk(board[1])) return { type: 'board', host: HOST, board: board[1] }
    return null
  },

  buildUrl(ref: SiteRef): string {
    return ref.type === 'board' ? boardUrl(ref.board) : threadUrl(ref.board, ref.threadkey, ref.res)
  },

  async getBoardInfo(ref: BoardRef, ctx: SiteContext): Promise<BoardInfo> {
    if (!refOk(ref)) throw ctx.errors.notFound()
    const res = await fetchText(ctx, `${boardUrl(ref.board)}SETTING.TXT`)
    if (res.status !== 200) return {}
    const setting = parseSetting(res.text)
    const limit = Number(setting.BBS_THREAD_STOP)
    return {
      ...(setting.BBS_TITLE ? { title: setting.BBS_TITLE } : {}),
      ...(setting.BBS_NONAME_NAME ? { noname: setting.BBS_NONAME_NAME } : {}),
      ...(Number.isInteger(limit) && limit > 0 ? { threadLimit: limit } : {}),
    }
  },

  async getThreadList(ref: BoardRef, ctx: SiteContext): Promise<ThreadRow[]> {
    if (!refOk(ref)) throw ctx.errors.notFound()
    const res = await fetchText(ctx, `${boardUrl(ref.board)}subject.txt`)
    if (res.status === 404) throw ctx.errors.notFound()
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`)
    return parseSubject(res.text)
  },

  async getThread(ref: ThreadRef, opts: ThreadFetchOptions, ctx: SiteContext): Promise<ThreadPage> {
    if (!refOk(ref)) throw ctx.errors.notFound()
    const cursor = parseCursor(opts.cursor)
    if (!opts.retry && cursor && cursor.bytes > 0 && cursor.posts > 0 && cursor.posts === opts.knownCount) {
      const rest = await readRest(ref, cursor, ctx)
      if (rest) return rest
      ctx.log.info(`${ref.board}/${ref.threadkey}: the dat changed before byte ${cursor.bytes}; reading it whole`)
    }
    return readWhole(ref, opts, ctx)
  },

  async getArchive(ref: BoardRef, _page: number, ctx: SiteContext): Promise<ArchivePage> {
    if (!refOk(ref)) throw ctx.errors.notFound()
    const ranges = [{ page: 0, label: 'kako' }]
    const res = await fetchText(ctx, `${boardUrl(ref.board)}kako.html`)
    if (res.status !== 200) return { page: 0, ranges, threads: [] }
    return { page: 0, ranges, threads: parseKako(res.text, ref.board) }
  },

  post: {
    async reply(ref: ThreadRef, draft: PostDraft, ctx: PostContext): Promise<PostResult> {
      if (!refOk(ref)) return { status: 'error', message: 'スレッドの URL が正しくありません' }
      const form = postForm(draft, { board: ref.board, threadkey: ref.threadkey })
      return send(ctx, threadUrl(ref.board, ref.threadkey), form, draft.confirmed)
    },

    async createThread(ref: BoardRef, draft: ThreadDraft, ctx: PostContext): Promise<PostResult> {
      if (!refOk(ref)) return { status: 'error', message: '板の URL が正しくありません' }
      const form = postForm(draft, { board: ref.board, subject: draft.subject })
      return send(ctx, boardUrl(ref.board), form, draft.confirmed)
    },
  },
}

export default plugin
