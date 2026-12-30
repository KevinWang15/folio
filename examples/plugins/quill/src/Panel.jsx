import { useEffect, useRef, useState } from 'react'
import { MarkdownText, navigate, paths, useActiveDocument, useAskHost } from '@folio/host'
import { Button, Icon, IconButton, Segmented, Select, Switch, TextInput } from '@folio/ui'
import { askWorkspace, quiz, related, summarize, webSearch } from './ai.js'
import { findWebSearch, inputFrom, linksFrom, resultText, simpleFields } from './mcp.js'
import { useStrings } from './strings.js'

// The panel Quill opens: Ask (your workspace), This page, Web and Tools (the gateway's MCP tools).

// What to tell the reader when AI can't run for them, by the reason `status()` or a run gives.
const unavailable = (t, reason) => ({ signedOut: t.signedOut, notAllowed: t.notAllowed, noKey: t.notReady })[reason]

/** Runs a model run and streams its answer; `stop()` cancels it. */
function useRun() {
  const { t } = useStrings()
  const [state, setState] = useState({ busy: false, text: '', error: '', phase: '' })
  const current = useRef(null)
  useEffect(() => () => current.current?.abort(), [])
  const start = async (make, { phases = {}, onDone } = {}) => {
    current.current?.abort()
    const controller = new AbortController()
    current.current = controller
    setState({ busy: true, text: '', error: '', phase: phases.start ?? '' })
    let text = ''
    try {
      const run = await make(controller.signal)
      for await (const event of run.events) {
        if (controller.signal.aborted) return
        if (event.type === 'tool-start') { text = ''; setState(s => ({ ...s, text: '', phase: phases[event.name] ?? s.phase })) }
        if (event.type === 'tool-end') onDone?.(event)
        if (event.type === 'text-delta') { text += event.text; setState(s => ({ ...s, text, phase: '' })) }
      }
      const result = await run.result
      if (controller.signal.aborted) return
      setState({
        busy: false, phase: '', text: result.text || text,
        error: result.status === 'failed' ? result.error : result.status === 'unavailable' ? unavailable(t, result.reason) : '',
      })
      return result
    } catch (error) {
      if (!controller.signal.aborted) setState({ busy: false, phase: '', text, error: error.message })
    }
  }
  const stop = () => { current.current?.abort(); setState(s => ({ ...s, busy: false, phase: '' })) }
  return { ...state, start, stop }
}

function PageCards({ pages }) {
  if (!pages.length) return null
  return (
    <ul className="quill-cards">
      {pages.map(page => (
        <li key={page.id}>
          <button type="button" className="quill-card" onClick={() => navigate(paths.doc(page.id))}>
            <Icon name="file" size={15} />
            <span><strong>{page.title}</strong><small>{page.spaceName}</small></span>
          </button>
        </li>
      ))}
    </ul>
  )
}

function Answer({ run, t }) {
  return (
    <div className="quill-answer" aria-live="polite">
      {run.phase && <p className="quill-phase">{run.phase}</p>}
      {run.text && <MarkdownText content={run.text} />}
      {run.error && <p className="quill-error">{t.failed}{run.error}</p>}
    </div>
  )
}

function AskTab({ ctx, prefs, mood }) {
  const { t, language } = useStrings()
  const doc = useActiveDocument()
  const run = useRun()
  const [question, setQuestion] = useState('')
  const [turns, setTurns] = useState([])
  const [pages, setPages] = useState([])
  const send = async event => {
    event.preventDefault()
    const asked = question.trim()
    if (!asked || run.busy) return
    setPages([])
    mood('think')
    const found = page => setPages(list => list.some(p => p.id === page.id) ? list : [...list, page])
    const current = prefs.readPage && doc ? { id: doc.documentId, title: doc.title } : null
    const result = await run.start(signal => askWorkspace(ctx, {
      name: prefs.name, language, question: asked, previous: turns.slice(-3), current, found, signal,
    }), { phases: { start: t.thinking, search_documents: t.searching, read_document: t.reading } })
    mood(result?.status === 'done' ? 'happy' : 'puzzled')
    if (result?.text) { setTurns(list => [...list, { question: asked, answer: result.text.slice(0, 600) }].slice(-6)); setQuestion('') }
  }
  return (
    <div className="quill-tab">
      <p className="quill-hint">{t.askHint}</p>
      <form className="quill-ask" onSubmit={send}>
        <TextInput className="quill-ask__input" value={question} maxLength={500} placeholder={t.askPlaceholder} onChange={e => setQuestion(e.target.value)} autoFocus />
        {run.busy ? <Button size="sm" onClick={run.stop}>{t.stop}</Button> : <Button size="sm" variant="primary" type="submit" disabled={!question.trim()}>{t.send}</Button>}
      </form>
      <Answer run={run} t={t} />
      <PageCards pages={pages} />
      {turns.length > 0 && !run.busy && <button type="button" className="quill-link" onClick={() => { setTurns([]); setPages([]); run.stop() }}>{t.newChat}</button>}
    </div>
  )
}

function Quiz({ questions, t, mood, onAgain }) {
  const [index, setIndex] = useState(0)
  const [picked, setPicked] = useState(null)
  const [right, setRight] = useState(0)
  const done = index >= questions.length
  if (done) return (
    <div className="quill-quiz">
      <p className="quill-score">{t.score(right, questions.length)}</p>
      <Button size="sm" onClick={onAgain}>{t.again}</Button>
    </div>
  )
  const item = questions[index]
  const choose = choice => {
    if (picked !== null) return
    setPicked(choice)
    const correct = choice === item.answer
    if (correct) setRight(n => n + 1)
    mood(correct ? 'happy' : 'puzzled')
  }
  return (
    <div className="quill-quiz">
      <p className="quill-question"><small>{index + 1} / {questions.length}</small> {item.question}</p>
      <ol className="quill-choices">
        {item.choices.map((choice, i) => (
          <li key={i}>
            <button type="button" onClick={() => choose(i)} disabled={picked !== null}
              data-state={picked === null ? undefined : i === item.answer ? 'right' : i === picked ? 'wrong' : undefined}>{choice}</button>
          </li>
        ))}
      </ol>
      {picked !== null && <>
        <p className="quill-why">{item.why}</p>
        <Button size="sm" variant="primary" onClick={() => { setIndex(i => i + 1); setPicked(null) }}>{t.next}</Button>
      </>}
    </div>
  )
}

function PageTab({ ctx, prefs, mood }) {
  const { t, language } = useStrings()
  const doc = useActiveDocument()
  const run = useRun()
  const [questions, setQuestions] = useState(null)
  const [pages, setPages] = useState([])
  const [loadingQuiz, setLoadingQuiz] = useState(false)
  const [quizError, setQuizError] = useState('')
  if (!prefs.readPage) return <p className="quill-hint">{t.pageOff}</p>
  if (!doc) return <p className="quill-hint">{t.noPage}</p>
  const base = { name: prefs.name, language, doc }
  const startQuiz = async () => {
    run.stop()
    setPages([]); setQuestions(null); setQuizError(''); setLoadingQuiz(true); mood('think')
    try { setQuestions(await quiz(ctx, { ...base })); mood('idle') } catch (error) { setQuizError(error.message); mood('puzzled') }
    setLoadingQuiz(false)
  }
  return (
    <div className="quill-tab">
      <p className="quill-hint"><Icon name="file" size={13} /> {doc.title}</p>
      <div className="quill-actions">
        <Button size="sm" disabled={run.busy || loadingQuiz} onClick={async () => {
          setQuestions(null); setPages([]); mood('think')
          const result = await run.start(signal => summarize(ctx, { ...base, signal }), { phases: { start: t.reading } })
          mood(result?.status === 'done' ? 'happy' : 'puzzled')
        }}>{t.summarize}</Button>
        <Button size="sm" disabled={run.busy || loadingQuiz} busy={loadingQuiz} onClick={startQuiz}>{t.quiz}</Button>
        <Button size="sm" disabled={run.busy || loadingQuiz} onClick={async () => {
          setQuestions(null); setPages([]); mood('think')
          const found = page => page.id !== doc.documentId && setPages(list => list.some(p => p.id === page.id) ? list : [...list, page])
          const result = await run.start(signal => related(ctx, { ...base, found, signal }), { phases: { start: t.searching } })
          mood(result?.status === 'done' ? 'happy' : 'puzzled')
        }}>{t.related}</Button>
      </div>
      {loadingQuiz && <p className="quill-phase">{t.thinking}</p>}
      {quizError && <p className="quill-error">{t.failed}{quizError}</p>}
      {questions ? <Quiz key={questions.map(q => q.question).join()} questions={questions} t={t} mood={mood} onAgain={startQuiz} /> : <Answer run={run} t={t} />}
      <PageCards pages={pages} />
    </div>
  )
}

function Links({ links }) {
  if (!links.length) return null
  return (
    <ul className="quill-links">
      {links.map(link => (
        <li key={link.href}><a href={link.href} target="_blank" rel="noopener noreferrer"><strong>{link.title}</strong><small>{link.domain}</small></a></li>
      ))}
    </ul>
  )
}

// Why there are no gateway tools, and the way to Ask AI's settings when reconnecting would help.
function GatewayProblem({ gateway, t }) {
  const askHost = useAskHost()
  return (
    <div className="quill-tab">
      <p className="quill-hint">{gateway.problem}</p>
      {gateway.fixable && <Button size="sm" onClick={() => askHost.openFloating({ page: 'settings' })}>{t.connect}</Button>}
    </div>
  )
}

function WebTab({ ctx, prefs, gateway, mood }) {
  const { t, language } = useStrings()
  const run = useRun()
  const [query, setQuery] = useState('')
  const [links, setLinks] = useState([])
  if (!prefs.web) return <p className="quill-hint">{t.webOff}</p>
  if (gateway.problem) return <GatewayProblem gateway={gateway} t={t} />
  const tool = gateway.tools && findWebSearch(gateway.tools)
  if (gateway.tools && !tool) return <p className="quill-hint">{t.noWeb}</p>
  const search = async event => {
    event.preventDefault()
    if (!query.trim() || run.busy || !tool) return
    setLinks([]); mood('think')
    const result = await run.start(signal => webSearch(ctx, { name: prefs.name, language, tool, query: query.trim(), signal }), {
      phases: { start: t.searching },
      onDone: step => { if (step.name === tool && step.output) setLinks(linksFrom(step.output)) },
    })
    mood(result?.status === 'done' ? 'happy' : 'puzzled')
  }
  return (
    <div className="quill-tab">
      <p className="quill-hint">{t.webHint}</p>
      <form className="quill-ask" onSubmit={search}>
        <TextInput className="quill-ask__input" value={query} maxLength={200} placeholder={t.webPlaceholder} onChange={e => setQuery(e.target.value)} autoFocus />
        {run.busy ? <Button size="sm" onClick={run.stop}>{t.stop}</Button> : <Button size="sm" variant="primary" type="submit" disabled={!query.trim() || !tool}>{t.search}</Button>}
      </form>
      <Answer run={run} t={t} />
      <Links links={links} />
    </div>
  )
}

// One tool, called by hand: a small form from its schema, and what it returned.
function ToolRow({ tool, connection, t }) {
  const fields = simpleFields(tool.inputSchema)
  const [open, setOpen] = useState(false)
  const [values, setValues] = useState({})
  const [state, setState] = useState(null)
  const call = async event => {
    event.preventDefault()
    setState({ busy: true })
    try {
      const result = await connection.call(tool.name, inputFrom(fields, values))
      setState({ text: resultText(result) || JSON.stringify(result.content ?? result).slice(0, 2000), error: result.isError, links: linksFrom(result) })
    } catch (error) {
      setState({ text: error.message, error: true })
    }
  }
  return (
    <li className="quill-tool">
      <button type="button" className="quill-tool__head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <code>{tool.name}</code><span>{tool.description}</span>
      </button>
      {open && (fields ? (
        <form className="quill-tool__form" onSubmit={call}>
          {fields.map(field => (
            <label key={field.name} title={field.description}>
              <span>{field.name}{field.required && ' *'}</span>
              {field.kind === 'boolean' ? <Switch checked={Boolean(values[field.name])} onChange={on => setValues({ ...values, [field.name]: on })} label={field.name} />
                : field.kind === 'choice' ? (
                  <Select value={values[field.name] ?? ''} onChange={e => setValues({ ...values, [field.name]: e.target.value })}>
                    <option value="" />{field.options.map(option => <option key={option}>{option}</option>)}
                  </Select>
                ) : <TextInput type={field.kind === 'string' ? 'text' : 'number'} required={field.required}
                    value={values[field.name] ?? ''} onChange={e => setValues({ ...values, [field.name]: e.target.value })} />}
            </label>
          ))}
          <Button size="sm" type="submit" className="quill-tool__run" busy={state?.busy}>{state?.busy ? t.running : t.run}</Button>
          {state && !state.busy && <>
            <pre className="quill-tool__result" data-error={state.error || undefined}>{state.text.slice(0, 2000)}</pre>
            <Links links={state.links ?? []} />
          </>}
        </form>
      ) : <p className="quill-hint">{JSON.stringify(tool.inputSchema).slice(0, 300)}</p>)}
    </li>
  )
}

function ToolsTab({ gateway }) {
  const { t } = useStrings()
  if (gateway.problem) return <GatewayProblem gateway={gateway} t={t} />
  if (!gateway.tools) return <p className="quill-phase">{t.thinking}</p>
  if (!gateway.tools.length) return <p className="quill-hint">{t.noTools}</p>
  return (
    <div className="quill-tab">
      <p className="quill-hint">{t.toolsHint}</p>
      <ul className="quill-tools">{gateway.tools.map(tool => <ToolRow key={tool.name} tool={tool} connection={gateway.connection} t={t} />)}</ul>
    </div>
  )
}

// The gateway's MCP connection, open while the panel is: its tools, or why there are none.
function useGateway(ctx, wanted) {
  const { t } = useStrings()
  const [gateway, setGateway] = useState({})
  useEffect(() => {
    if (!wanted) return
    const controller = new AbortController()
    let connection = null
    ctx.ai.mcp({ signal: controller.signal }).then(
      open => { connection = open; setGateway({ connection: open, tools: open.tools }) },
      error => {
        if (controller.signal.aborted) return
        const problem = { noGateway: t.noGateway, otherProvider: t.otherProvider, noKey: t.notReady }[error.reason] ?? t.failed + error.message
        setGateway({ problem, fixable: error.reason === 'otherProvider' || error.reason === 'noKey' })
      },
    )
    return () => { controller.abort(); connection?.close().catch(() => undefined) }
  }, [ctx, wanted, t])
  return gateway
}

export function Panel({ ctx, prefs, status, onClose, mood }) {
  const { t } = useStrings()
  const askHost = useAskHost()
  const [tab, setTab] = useState('ask')
  const gateway = useGateway(ctx, status === 'ready' && (tab === 'web' || tab === 'tools'))
  const blocked = unavailable(t, status)
  return (
    <section className="quill-panel" role="dialog" aria-label={prefs.name}>
      <header className="quill-panel__head">
        <strong>{prefs.name}</strong>
        <IconButton size="sm" icon="close" label={t.close} onClick={onClose} />
      </header>
      {blocked ? (
        <div className="quill-tab">
          <p className="quill-hint">{blocked}</p>
          {status === 'noKey' && <Button size="sm" variant="primary" onClick={() => askHost.openFloating({ page: 'settings' })}>{t.connect}</Button>}
        </div>
      ) : status !== 'ready' ? <p className="quill-phase">{t.thinking}</p> : <>
        <div className="quill-tabs">
          <Segmented ariaLabel={prefs.name} value={tab} onChange={setTab}
            options={[{ value: 'ask', label: t.ask }, { value: 'page', label: t.page }, { value: 'web', label: t.web }, { value: 'tools', label: t.tools }]} />
        </div>
        {tab === 'ask' && <AskTab ctx={ctx} prefs={prefs} mood={mood} />}
        {tab === 'page' && <PageTab ctx={ctx} prefs={prefs} mood={mood} />}
        {tab === 'web' && <WebTab ctx={ctx} prefs={prefs} gateway={gateway} mood={mood} />}
        {tab === 'tools' && <ToolsTab gateway={gateway} />}
      </>}
    </section>
  )
}
