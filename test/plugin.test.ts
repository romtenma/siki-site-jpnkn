import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'

import { createTestContext, readManifest, runArchive, runCreateThread, runReply, runResolveUrl, runThread, runThreadList } from '@romtenma/siki-site-plugin-sdk/testing'
import type { FetchInit } from '@romtenma/siki-site-plugin-sdk'
import plugin, { datUrl, kakoUrl, parseCursor, postForm, readAnswer, writeUrl } from '../src/index'

// The dat, subject.txt and SETTING.TXT here are written in the form bbs.jpnkn.com served
// them (December 2026) rather than copied, so the tests hold no one's posts. ctx.fetch
// gives text already decoded from Shift_JIS, so byte counts are made up but consistent.

const { manifest, errors } = readManifest(join(__dirname, '..'))
const domains = manifest?.domains ?? []
const HOST = 'bbs.jpnkn.com'
const KEY = '1714647543'
const board = { type: 'board', host: HOST, board: 'develop' } as const
const thread = { type: 'thread', host: HOST, board: 'develop', threadkey: KEY } as const
const THREAD_URL = `https://${HOST}/test/read.cgi/develop/${KEY}/`
const DAT = datUrl('develop', KEY)

const line = (n: number, body: string, title = '') =>
  `名無しさん@7144<>sage<>2024/05/0${n}(木) 19:59:03.51<>${body}<>${title}`
const DAT_TEXT = [
  line(1, '不具合の報告はこちら<br>※前スレ', '開発スレッド &amp; その2'),
  `</b>◆JPNKNJ2/PM<b><><>2024/05/03(金) 04:38:00.13<>&gt;&gt;1<br>It&#039;s&#032;ok<>`,
  line(3, '読めない�バイト'),
].join('\n') + '\n'

const range = (init: FetchInit) => init.headers?.range

test('the manifest is valid and declares slips, replies and threads', () => {
  assert.deepEqual(errors, [])
  assert.equal(manifest?.id, 'jpnkn')
  assert.deepEqual(manifest?.domains, ['jpnkn.com'])
  assert.deepEqual(manifest?.thread, { slip: true })
  assert.deepEqual(manifest?.post, { reply: true, createThread: true })
})

test('URLs resolve with the built-in interpreter\'s server, board and key', async () => {
  const ctx = createTestContext()
  const resolve = async (url: string) => (await runResolveUrl(plugin, url, ctx, domains))
  assert.deepEqual((await resolve(`https://${HOST}/develop/`)).ref, board)
  assert.deepEqual((await resolve(`http://${HOST}/develop`)).ref, board)
  assert.deepEqual((await resolve(`https://${HOST}/develop/index.html`)).ref, board)
  assert.deepEqual((await resolve(THREAD_URL)).ref, thread)
  assert.deepEqual((await resolve(`${THREAD_URL}5`)).ref, { ...thread, res: 5 })
  assert.deepEqual((await resolve(`${THREAD_URL}10-20`)).ref, { ...thread, res: 10 })
  assert.deepEqual((await resolve(`${THREAD_URL}l50`)).ref, thread)
  assert.deepEqual((await resolve(DAT)).ref, thread)
  assert.deepEqual((await resolve(kakoUrl('develop', KEY))).ref, thread)
  for (const url of [`https://${HOST}/`, `https://${HOST}/test/`, `https://${HOST}/login.html`, `https://${HOST}/develop/admin/setting`,
    `https://${HOST}/test/read.cgi/develop/12345/`, 'https://jpnkn.com/develop/', 'https://api.jpnkn.com/develop/', 'https://doc.bbs.jpnkn.com/develop/']) {
    assert.equal((await resolve(url)).ref, null, url)
  }
  assert.equal((await resolve(THREAD_URL)).error, undefined)

  assert.equal(plugin.buildUrl(board), `https://${HOST}/develop/`)
  assert.equal(plugin.buildUrl(thread), THREAD_URL)
  assert.equal(plugin.buildUrl({ ...thread, res: 5 }), `${THREAD_URL}5`)
})

test('the board reads SETTING.TXT and subject.txt in Shift_JIS with a Monazilla user agent', async () => {
  const ctx = createTestContext({
    plugin: { id: 'jpnkn', version: '1.0.0' },
    routes: {
      [`https://${HOST}/develop/SETTING.TXT`]: 'BBS_TITLE=BBS.JPNKN.COM 開発掲示板\nBBS_NONAME_NAME=名無しさん@7144\nBBS_PROXY_CHECK=\nBBS_RES_MAX=1000\n',
      [`https://${HOST}/develop/subject.txt`]: [
        `${KEY}.dat<>開発スレッド その2 (685)`,
        '1770787270.dat<>スレ立てテスト&#x1f97a;&#x2605;2 &amp; &lt;b&gt; (1)',
        'broken line',
        '',
      ].join('\n'),
    },
  })
  assert.deepEqual(await plugin.getBoardInfo!(board, ctx), { title: 'BBS.JPNKN.COM 開発掲示板', noname: '名無しさん@7144' })
  const { rows } = await runThreadList(plugin, board, ctx)
  assert.deepEqual(rows, [
    { threadkey: KEY, title: '開発スレッド その2', resCount: 685, createdAt: Number(KEY) * 1000 },
    { threadkey: '1770787270', title: 'スレ立てテスト🥺★2 & <b>', resCount: 1, createdAt: 1770787270000 },
  ])
  for (const r of ctx.requests) {
    assert.equal(r.init.encoding, 'cp932')
    assert.equal(r.init.headers?.['user-agent'], 'Monazilla/1.00 SikiSP/1.0.0')
  }

  const missing = createTestContext({ routes: { [`https://${HOST}/develop/SETTING.TXT`]: 'BBS_THREAD_STOP=1000\n' } })
  assert.deepEqual(await plugin.getBoardInfo!(board, missing), { threadLimit: 1000 })
  await assert.rejects(plugin.getThreadList(board, missing), (e: any) => e.code === 'not_found')
  assert.deepEqual(await plugin.getBoardInfo!(board, createTestContext()), {}, 'a board without SETTING.TXT still opens')
})

test('a thread is read whole with bytes=0- and keeps its byte length in the cursor', async () => {
  const ctx = createTestContext({
    routes: { [DAT]: (_url, init) => (range(init as FetchInit) === 'bytes=0-' ? { status: 206, text: DAT_TEXT, headers: { 'content-range': 'bytes 0-299/300' } } : { status: 500 }) },
  })
  const { page, text } = await runThread(plugin, thread, ctx)
  assert.equal(page.title, '開発スレッド & その2')
  assert.equal(page.cursor, '300:3')
  assert.deepEqual(page.posts.map(p => p.num), [1, 2, 3])
  assert.equal(page.posts[1].name, '</b>◆JPNKNJ2/PM<b>')
  assert.equal(page.posts[1].body, '&gt;&gt;1<br>It\'s ok', '&#039; and &#032; as the built-in datify')
  assert.equal(page.posts[2].body, '読めないバイト', 'U+FFFD is dropped from bodies')
  assert.equal(text.split('\n')[0], '1<>名無しさん@7144<>sage<>2024/05/01(木) 19:59:03.51<>不具合の報告はこちら<br>※前スレ<>開発スレッド & その2',
    'the date column is kept whole for Siki to parse as the built-in did')

  const plain = createTestContext({ routes: { [DAT]: { status: 200, text: DAT_TEXT, headers: { 'content-length': '300' } } } })
  assert.equal((await runThread(plugin, thread, plain)).page.cursor, '300:3', 'an uncompressed 200 gives its length')
  const gzip = createTestContext({ routes: { [DAT]: { status: 200, text: DAT_TEXT, headers: { 'content-length': '120', 'content-encoding': 'gzip' } } } })
  assert.equal((await runThread(plugin, thread, gzip)).page.cursor, '', 'a compressed length is not the dat\'s')
  const cut = createTestContext({ routes: { [DAT]: { status: 206, text: DAT_TEXT + line(4, '書きかけ'), headers: { 'content-range': 'bytes 0-339/340' } } } })
  const cutPage = (await runThread(plugin, thread, cut)).page
  assert.equal(cutPage.posts.length, 4)
  assert.equal(cutPage.cursor, '', 'a post cut short leaves no cursor, so the next read is whole')
})

test('an update reads from the byte before the stored length', async () => {
  const rest = '\n' + [line(4, '四'), line(5, '五')].join('\n') + '\n'
  const ctx = createTestContext({
    routes: { [DAT]: (_url, init) => (range(init as FetchInit) === 'bytes=299-' ? { status: 206, text: rest, headers: { 'content-range': 'bytes 299-379/380' } } : { status: 500 }) },
  })
  const { page, text } = await runThread(plugin, thread, ctx, { knownCount: 3, cursor: '300:3' })
  assert.deepEqual(page.posts.map(p => p.num), [4, 5])
  assert.equal(page.cursor, '380:5')
  assert.equal(page.title, undefined)
  assert.match(text, /^%%IDX_OFFSET=3%%4<>/)

  const same = createTestContext({ routes: { [DAT]: { status: 206, text: '\n', headers: { 'content-range': 'bytes 299-299/300' } } } })
  await assert.rejects(runThread(plugin, thread, same, { knownCount: 3, cursor: '300:3' }), (e: any) => e.code === 'unchanged')
  const notModified = createTestContext({ routes: { [DAT]: { status: 304 } } })
  await assert.rejects(runThread(plugin, thread, notModified, { knownCount: 3, cursor: '300:3' }), (e: any) => e.code === 'unchanged')
})

test('a rewritten dat, a cursor that does not match the stored posts, and retry read the dat whole', async () => {
  const whole = { status: 206, text: DAT_TEXT, headers: { 'content-range': 'bytes 0-299/300' } }
  const rewritten = createTestContext({
    routes: { [DAT]: (_url, init) => (range(init as FetchInit) === 'bytes=0-' ? whole : { status: 206, text: 'あぼーん\n', headers: { 'content-range': 'bytes 299-310/311' } }) },
  })
  const page = (await runThread(plugin, thread, rewritten, { knownCount: 3, cursor: '300:3' })).page
  assert.deepEqual(page.posts.map(p => p.num), [1, 2, 3])
  assert.deepEqual(rewritten.requests.map(r => range(r.init)), ['bytes=299-', 'bytes=0-'])
  assert.ok(rewritten.logs.some(l => String(l.args[0]).includes('reading it whole')))

  const shrank = createTestContext({ routes: { [DAT]: (_url, init) => (range(init as FetchInit) === 'bytes=0-' ? whole : { status: 416 }) } })
  assert.equal((await runThread(plugin, thread, shrank, { knownCount: 3, cursor: '500:3' })).page.cursor, '300:3')

  for (const opts of [{ knownCount: 2, cursor: '300:3' }, { knownCount: 3, cursor: '300:3', retry: true }, { knownCount: 3 }, { knownCount: 3, cursor: 'junk' }]) {
    const ctx = createTestContext({ routes: { [DAT]: whole } })
    await runThread(plugin, thread, ctx, opts)
    assert.deepEqual(ctx.requests.map(r => range(r.init)), ['bytes=0-'], JSON.stringify(opts))
  }
  assert.deepEqual(parseCursor('300:3'), { bytes: 300, posts: 3 })
})

test('a dat that dat/ no longer serves is looked for in kako/, else the thread is gone', async () => {
  const kako = createTestContext({ routes: { [kakoUrl('develop', KEY)]: DAT_TEXT } })
  const page = (await runThread(plugin, thread, kako)).page
  assert.equal(page.archived, true)
  assert.equal(page.posts.length, 3)
  assert.equal(page.cursor, '')
  assert.equal(kakoUrl('develop', KEY), `https://${HOST}/develop/kako/1714/17146/${KEY}.dat`)

  await assert.rejects(runThread(plugin, thread, createTestContext()), (e: any) => e.code === 'not_found')
  await assert.rejects(runThread(plugin, thread, createTestContext(), { knownCount: 3 }), (e: any) => e.code === 'gone')
  await assert.rejects(runThread(plugin, thread, createTestContext({ routes: { [DAT]: { status: 503 } } })), /HTTP 503/)
})

test('the past-log warehouse lists kako.html as the built-in read it', async () => {
  const kakoHtml = [
    '<table><tr><th>タイトル</th><th>レス</th></tr>',
    `<tr><td><a href="/test/read.cgi/develop/1568136883/">開発スレッド その1 &amp; 前</a></td><td>1080</td></tr>`,
    `<tr><td><a href="https://${HOST}/test/read.cgi/develop/1568136883/">重複</a></td><td>1</td></tr>`,
    `<tr><td><a href="/test/read.cgi/other/1568136884/">別の板</a></td><td>5</td></tr>`,
    `<tr><td><a href="/test/read.cgi/develop/1568136885/">数の書き方 (12)</a> 最終 (34)</td></tr>`,
    '</table>',
  ].join('\n')
  const ctx = createTestContext({ routes: { [`https://${HOST}/develop/kako.html`]: kakoHtml } })
  const { value, warnings } = await runArchive(plugin, board, ctx)
  assert.deepEqual(warnings, [])
  assert.deepEqual(value.ranges, [{ page: 0, label: 'kako' }])
  assert.deepEqual(value.threads, [
    { threadkey: '1568136883', title: '開発スレッド その1 & 前', resCount: 1080 },
    { threadkey: '1568136885', title: '数の書き方 (12)', resCount: 34 },
  ])
  const empty = createTestContext({ routes: { [`https://${HOST}/develop/kako.html`]: '<div>まだ空っぽみたいです(´・ω・`)</div>' } })
  assert.deepEqual((await runArchive(plugin, board, empty)).value.threads, [])
})

test('a reply goes to bbs.cgi in Shift_JIS with the fields and headers of Siki\'s built-in 2ch writing', async () => {
  const done = { text: '<html><head><title>書きこみました。</title></head><body>書きこみが終わりました。</body></html>', headers: { 'x-resnum': '686' } }
  const ctx = createTestContext({ routes: { [`POST ${writeUrl()}`]: done }, domains })
  const { result } = await runReply(plugin, thread, ctx, { name: '名無し', mail: 'sage', message: '〜テスト～\n2行目' }, domains)
  assert.deepEqual(result, { status: 'posted', num: 686 })
  const [{ url, init }] = ctx.sends
  assert.equal(url, `https://${HOST}/test/bbs.cgi`)
  assert.equal(init.encoding, 'cp932')
  assert.deepEqual(init.headers, { referer: THREAD_URL, 'content-type': 'application/x-www-form-urlencoded', accept: '*/*', 'upgrade-insecure-requests': '1' })
  const form = init.body as Record<string, string>
  assert.deepEqual(Object.keys(form), ['submit', 'time', 'bbs', 'key', 'FROM', 'mail', 'MESSAGE'])
  assert.equal(form.submit, '書き込む')
  assert.equal(form.bbs, 'develop')
  assert.equal(form.key, KEY)
  assert.equal(form.MESSAGE, '&#12316;テスト&#12316;\n2行目', '〜 and ～ as the built-in sent them')
  const now = Math.floor(Date.now() / 1000)
  assert.ok(Number(form.time) <= now - 50 && Number(form.time) >= now - 81)

  const thread2 = createTestContext({ routes: { [`POST ${writeUrl()}`]: done.text }, domains })
  assert.deepEqual((await runCreateThread(plugin, board, thread2, { subject: '新スレ〜', message: '本文' }, domains)).result, { status: 'posted' })
  const t = thread2.sends[0].init
  assert.equal((t.headers as Record<string, string>).referer, `https://${HOST}/develop/`)
  assert.deepEqual(t.body, { submit: '新規スレッド作成', time: (t.body as any).time, bbs: 'develop', FROM: '', mail: '', MESSAGE: '本文', subject: '新スレ&#12316;' })
  assert.deepEqual(postForm({ name: '', mail: '', message: 'x', confirmed: false }, { board: 'develop', threadkey: KEY }, 1_800_000_000_000).key, KEY)
})

test('a confirmation page\'s hidden fields go with the confirmed post', async () => {
  const confirm = '<html><!-- 2ch_X:cookie --><head><title>■ 書き込み確認 ■</title></head><body>書き込み確認します。<input type=hidden name="yuki" value="akari"></body></html>'
  let answer = confirm
  const ctx = createTestContext({ routes: { [`POST ${writeUrl()}`]: () => answer }, domains })
  assert.deepEqual((await runReply(plugin, thread, ctx, { message: 'a' }, domains)).result, { status: 'confirm', message: '書き込み確認します。' })
  assert.deepEqual(ctx.storeData()[`confirm:${HOST}`], { yuki: 'akari' })
  answer = '<title>書きこみました。</title>'
  assert.equal((await runReply(plugin, thread, ctx, { message: 'a', confirmed: true }, domains)).result.status, 'posted')
  assert.equal((ctx.sends[1].init.body as Record<string, string>).yuki, 'akari')
  assert.equal(ctx.storeData()[`confirm:${HOST}`], undefined)
})

test('the site\'s answers: authentication URL, empty body, errors', () => {
  const res = (text: string, status = 200) => ({ status, url: writeUrl(), headers: {}, text })
  const auth = readAnswer(res('<html><body>書き込むには認証が必要です。<br>認証URL：<a href="https://bbs.jpnkn.com/auth?t=abc&amp;x=1">こちら</a></body></html>'))
  assert.equal(auth.status, 'confirm')
  assert.match((auth as any).message, /^書き込むには認証が必要です。認証URL：こちら\nhttps:\/\/bbs\.jpnkn\.com\/auth\?t=abc&x=1$/)
  assert.deepEqual(readAnswer(res('')), { status: 'error', message: '書き込みの応答が空でした' })
  assert.deepEqual(readAnswer(res('<html><head><title>ＥＲＲＯＲ！</title></head><body><b>ERROR: 本文がありません！</b></body></html>')),
    { status: 'error', message: 'ERROR: 本文がありません！' })
  assert.deepEqual(readAnswer(res('https://bbs.jpnkn.com/login.html')), { status: 'browser', url: 'https://bbs.jpnkn.com/login.html' })
  assert.deepEqual(readAnswer(res('https://example.com/x')), { status: 'error', message: 'https://example.com/x' })
  assert.deepEqual(readAnswer(res('<html><body>利用規約に同意してください</body></html>')), { status: 'confirm', message: '利用規約に同意してください' })
  assert.deepEqual(readAnswer(res('nope', 403)), { status: 'error', message: 'nope' })
})
