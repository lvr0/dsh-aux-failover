window.__ModuleLoader__.load({
  id: 'dsh-aux-failover',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useState } = React

    const API = '/dsh-aux-failover'
    const routeKey = (provider, model) => JSON.stringify([provider, model])

    async function api(path, body) {
      const options =
        body === undefined
          ? undefined
          : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      const res = await fetch(API + path, options)
      const data = await res.json().catch(() => null)
      if (!res.ok || !data || data.ok === false) throw new Error(data?.error ?? 'HTTP ' + res.status)
      return data
    }

    const styles = {
      card: { display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 0', fontSize: 13, color: 'inherit' },
      row: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
      list: { display: 'flex', flexDirection: 'column', gap: 6 },
      item: {
        display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
        border: '1px solid rgba(127,127,127,0.35)', borderRadius: 8, padding: '6px 10px',
      },
      itemSelected: { background: 'rgba(77,163,255,0.10)', borderColor: 'rgba(77,163,255,0.55)' },
      dragging: { opacity: 0.45 },
      dragOver: { outline: '2px solid rgba(77,163,255,0.75)', outlineOffset: -1 },
      handle: { cursor: 'grab', userSelect: 'none', opacity: 0.65, fontSize: 14, lineHeight: 1, padding: '0 2px' },
      badge: { fontSize: 11, opacity: 0.7, fontFamily: 'monospace' },
      button: {
        border: '1px solid rgba(127,127,127,0.4)', borderRadius: 6, padding: '2px 8px',
        background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 12,
      },
      primary: { background: 'rgba(77,163,255,0.18)' },
      danger: {
        border: '1px solid rgba(255,122,110,0.5)', borderRadius: 6, padding: '2px 8px',
        background: 'transparent', color: '#ff7a6e', cursor: 'pointer', fontSize: 12,
      },
      result: { fontSize: 12, opacity: 0.9, margin: 0, padding: '4px 10px', wordBreak: 'break-all' },
      ok: { color: '#37d6a0' },
      bad: { color: '#ff7a6e' },
      muted: { opacity: 0.65, fontSize: 12 },
      search: {
        border: '1px solid rgba(127,127,127,0.4)', borderRadius: 6, padding: '4px 8px',
        background: 'transparent', color: 'inherit', fontSize: 12, minWidth: 180, flex: '1 1 180px',
      },
      catalogBox: {
        display: 'flex', flexDirection: 'column', gap: 8,
        border: '1px solid rgba(127,127,127,0.25)', borderRadius: 8, padding: '8px 10px',
        maxHeight: 280, overflowY: 'auto',
      },
      group: { display: 'flex', flexDirection: 'column', gap: 2 },
      groupHeader: { display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 },
      modelRow: { display: 'flex', alignItems: 'center', gap: 6, padding: '1px 0 1px 18px', cursor: 'pointer' },
    }

    function TestResult({ result }) {
      if (result.state === 'testing') return h('p', { style: styles.result }, '测试中…（最长 60 秒）')
      if (result.ok) {
        return h('p', { style: { ...styles.result, ...styles.ok } },
          '✓ ' + result.ms + 'ms 生成：' + (result.empty ? '（空输出！）' : result.text))
      }
      return h('p', { style: { ...styles.result, ...styles.bad } },
        '✗ ' + (result.ms !== undefined ? result.ms + 'ms ' : '') +
          (result.code ? '[' + result.code + '] ' : '') + result.error)
    }

    function Card() {
      const [cfg, setCfg] = useState(null)
      const [catalog, setCatalog] = useState(null)
      const [status, setStatus] = useState('')
      const [saving, setSaving] = useState(false)
      const [tests, setTests] = useState({})
      const [selected, setSelected] = useState(() => new Set())
      const [dragIndex, setDragIndex] = useState(null)
      const [overIndex, setOverIndex] = useState(null)
      const [pick, setPick] = useState(() => new Set())
      const [query, setQuery] = useState('')

      const load = useCallback(async () => {
        try {
          setCfg(await api('/config'))
          return true
        } catch (error) {
          setStatus('加载配置失败：' + error.message)
          return false
        }
      }, [])
      useEffect(() => { load() }, [load])
      useEffect(() => {
        api('/catalog')
          .then(setCatalog)
          .catch((error) => setCatalog({ providers: [], error: error.message }))
      }, [])
      useEffect(() => {
        if (cfg === null) return
        const keys = new Set((Array.isArray(cfg.candidates) ? cfg.candidates : []).map((c) => routeKey(c.provider, c.model)))
        setSelected((current) => {
          const next = new Set([...current].filter((key) => keys.has(key)))
          return next.size === current.size ? current : next
        })
      }, [cfg])

      if (cfg === null) {
        return h('div', { style: styles.card }, status || '加载配置中…')
      }

      const candidates = Array.isArray(cfg.candidates) ? cfg.candidates : []
      const candidateKeys = new Set(candidates.map((c) => routeKey(c.provider, c.model)))
      const patch = (part) => setCfg((current) => ({ ...current, ...part }))

      const reorder = (from, to) => {
        if (from === null || from < 0 || to < 0 || from >= candidates.length || to >= candidates.length || from === to) return
        const next = [...candidates]
        const moved = next.splice(from, 1)[0]
        next.splice(to, 0, moved)
        patch({ candidates: next })
      }
      const removeAt = (index) => patch({ candidates: candidates.filter((_, k) => k !== index) })

      const toggleSelected = (key) => setSelected((current) => {
        const next = new Set(current)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        return next
      })
      const allSelected = candidates.length > 0 && candidates.every((c) => selected.has(routeKey(c.provider, c.model)))
      const toggleAll = () => setSelected(allSelected ? new Set() : new Set(candidates.map((c) => routeKey(c.provider, c.model))))
      const removeSelected = () => {
        patch({ candidates: candidates.filter((c) => !selected.has(routeKey(c.provider, c.model))) })
        setSelected(new Set())
      }

      const providers = Array.isArray(catalog?.providers) ? catalog.providers : []
      const q = query.trim().toLowerCase()
      const visibleProviders = []
      for (const p of providers) {
        const models = Array.isArray(p.models) ? p.models : []
        if (q === '') { visibleProviders.push({ provider: p, models }); continue }
        const providerHit = String(p.id).toLowerCase().includes(q) || String(p.name ?? '').toLowerCase().includes(q)
        if (providerHit) { visibleProviders.push({ provider: p, models }); continue }
        const kept = models.filter((m) => String(m.id).toLowerCase().includes(q) || String(m.name ?? '').toLowerCase().includes(q))
        if (kept.length > 0) visibleProviders.push({ provider: p, models: kept })
      }

      let pickCount = 0
      for (const key of pick) if (!candidateKeys.has(key)) pickCount++
      const togglePick = (key) => setPick((current) => {
        const next = new Set(current)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        return next
      })
      const toggleGroup = (p, models) => setPick((current) => {
        const next = new Set(current)
        const addable = models.filter((m) => !candidateKeys.has(routeKey(p.id, m.id)))
        const allPicked = addable.length > 0 && addable.every((m) => next.has(routeKey(p.id, m.id)))
        for (const m of addable) {
          const key = routeKey(p.id, m.id)
          if (allPicked) next.delete(key)
          else next.add(key)
        }
        return next
      })
      const addPicked = () => {
        const seenKeys = new Set(candidateKeys)
        const additions = []
        for (const p of providers) {
          const models = Array.isArray(p.models) ? p.models : []
          for (const m of models) {
            const key = routeKey(p.id, m.id)
            if (!pick.has(key) || seenKeys.has(key)) continue
            seenKeys.add(key)
            additions.push({ provider: p.id, model: m.id })
          }
        }
        if (additions.length === 0) { setStatus('没有可加入的新模型'); return }
        patch({ candidates: [...candidates, ...additions] })
        setPick(new Set())
        setStatus('已加入 ' + additions.length + ' 个模型，尚未保存')
      }

      const runTest = async (candidate) => {
        const key = routeKey(candidate.provider, candidate.model)
        setTests((current) => ({ ...current, [key]: { state: 'testing' } }))
        try {
          const result = await api('/test', { provider: candidate.provider, model: candidate.model })
          setTests((current) => ({ ...current, [key]: { state: 'done', ...result } }))
        } catch (error) {
          setTests((current) => ({ ...current, [key]: { state: 'done', ok: false, error: error.message } }))
        }
      }

      const save = async () => {
        setSaving(true)
        setStatus('')
        try {
          await api('/config', { enabled: cfg.enabled !== false, verbose: cfg.verbose === true, candidates })
          if (await load()) setStatus('已保存并生效')
        } catch (error) {
          setStatus('保存失败：' + error.message)
        } finally {
          setSaving(false)
        }
      }

      return h('div', { style: styles.card },
        h('div', { style: styles.row },
          h('strong', null, '辅助模型失败轮转'),
          h('label', { style: styles.row },
            h('input', { type: 'checkbox', checked: cfg.enabled !== false, onChange: (event) => patch({ enabled: event.target.checked }) }), '启用轮转'),
          h('label', { style: styles.row },
            h('input', { type: 'checkbox', checked: cfg.verbose === true, onChange: (event) => patch({ verbose: event.target.checked }) }), '轮转日志'),
        ),
        h('div', { style: styles.muted },
          '按顺序尝试；一个候选报错且尚未输出内容时，自动换下一个。主会话模型不受影响。测试按钮只测单条路线，不参与轮转。'),
        h('div', { style: styles.row },
          h('label', { style: styles.row },
            h('input', { type: 'checkbox', checked: allSelected, disabled: candidates.length === 0, onChange: toggleAll }), '全选'),
          h('button', { style: styles.danger, disabled: selected.size === 0 || saving, onClick: removeSelected },
            selected.size > 0 ? '删除所选 (' + selected.size + ')' : '删除所选'),
          h('span', { style: styles.muted }, '拖动左侧手柄调整顺序'),
        ),
        h('div', { style: styles.list },
          candidates.map((candidate, index) => {
            const key = routeKey(candidate.provider, candidate.model)
            const itemStyle = {
              ...styles.item,
              ...(selected.has(key) ? styles.itemSelected : {}),
              ...(dragIndex === index ? styles.dragging : {}),
              ...(overIndex === index && dragIndex !== null && dragIndex !== index ? styles.dragOver : {}),
            }
            return h('div', {
              key: key + '/' + index,
              style: itemStyle,
              onDragOver: (event) => {
                if (dragIndex === null) return
                event.preventDefault()
                event.dataTransfer.dropEffect = 'move'
                setOverIndex(index)
              },
              onDrop: (event) => {
                event.preventDefault()
                const raw = dragIndex !== null ? dragIndex : Number(event.dataTransfer.getData('text/plain'))
                reorder(Number.isInteger(raw) ? raw : null, index)
                setDragIndex(null)
                setOverIndex(null)
              },
            },
              h('span', {
                style: styles.handle,
                draggable: true,
                title: '拖动排序',
                onDragStart: (event) => {
                  setDragIndex(index)
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData('text/plain', String(index))
                },
                onDragEnd: () => { setDragIndex(null); setOverIndex(null) },
              }, '⠿'),
              h('input', {
                type: 'checkbox',
                checked: selected.has(key),
                onChange: () => toggleSelected(key),
                title: '多选',
              }),
              h('span', { style: styles.badge }, '#' + (index + 1)),
              h('span', null, candidate.provider + ' / ' + candidate.model),
              h('button', { style: styles.button, disabled: index === 0, onClick: () => reorder(index, index - 1), title: '上移' }, '↑'),
              h('button', { style: styles.button, disabled: index === candidates.length - 1, onClick: () => reorder(index, index + 1), title: '下移' }, '↓'),
              h('button', { style: styles.button, onClick: () => removeAt(index) }, '删除'),
              h('button', { style: { ...styles.button, ...styles.primary }, onClick: () => runTest(candidate) }, '测试'),
              tests[key] !== undefined ? h(TestResult, { result: tests[key] }) : null,
            )
          }),
          candidates.length === 0 ? h('div', { style: styles.muted }, '候选列表为空：报错时不会轮转。') : null,
        ),
        h('div', { style: styles.row },
          h('strong', null, '从模型目录加入'),
          h('span', { style: styles.muted }, '可跨供应商多选，一次加入'),
        ),
        h('div', { style: styles.row },
          h('input', {
            type: 'search',
            value: query,
            onChange: (event) => setQuery(event.target.value),
            placeholder: '搜索供应商或模型',
            style: styles.search,
          }),
          h('button', {
            style: { ...styles.button, ...styles.primary },
            disabled: pickCount === 0,
            onClick: addPicked,
          }, pickCount > 0 ? '加入所选 (' + pickCount + ')' : '加入所选'),
          catalog?.error ? h('span', { style: styles.bad }, '模型目录读取失败：' + catalog.error) : null,
        ),
        h('div', { style: styles.catalogBox },
          catalog === null
            ? h('span', { style: styles.muted }, '读取模型目录…')
            : providers.length === 0
              ? (catalog.error ? null : h('span', { style: styles.muted }, '模型目录为空'))
              : visibleProviders.length === 0
                ? h('span', { style: styles.muted }, '没有匹配的模型')
                : visibleProviders.map(({ provider: p, models }) => {
                    const addable = models.filter((m) => !candidateKeys.has(routeKey(p.id, m.id)))
                    const allPicked = addable.length > 0 && addable.every((m) => pick.has(routeKey(p.id, m.id)))
                    return h('div', { key: p.id, style: styles.group },
                      h('div', { style: styles.groupHeader },
                        h('input', {
                          type: 'checkbox',
                          disabled: addable.length === 0,
                          checked: allPicked,
                          onChange: () => toggleGroup(p, models),
                          title: '全选本供应商未加入的模型',
                        }),
                        h('span', null, p.name === p.id ? p.id : p.name + ' (' + p.id + ')'),
                        h('span', { style: styles.badge }, String(models.length)),
                      ),
                      p.error ? h('div', { style: { ...styles.bad, fontSize: 12 } }, '模型列表失败：' + p.error) : null,
                      models.map((m) => {
                        const key = routeKey(p.id, m.id)
                        const added = candidateKeys.has(key)
                        return h('label', { key: m.id, style: styles.modelRow },
                          h('input', {
                            type: 'checkbox',
                            disabled: added,
                            checked: added || pick.has(key),
                            onChange: () => { if (!added) togglePick(key) },
                          }),
                          h('span', null, m.name === m.id ? m.id : m.name + ' (' + m.id + ')'),
                          added ? h('span', { style: styles.badge }, '已加入') : null,
                        )
                      }),
                    )
                  })
        ),
        h('div', { style: styles.row },
          h('button', { style: { ...styles.button, ...styles.primary }, disabled: saving, onClick: save },
            saving ? '保存中…' : '保存'),
          status ? h('span', { style: styles.muted }, status) : null,
        ),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // The card lives on the Plugins page (bundle detail view) only; the
        // official auxiliary-model settings stay untouched in Settings → Models.
        try {
          ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
            name: 'plugins.bundle.config',
            id: 'aux-failover-bundle-config',
            key: 'dsh-aux-failover',
            order: 50,
          }, (ownerProps = {}) => (ownerProps?.view === 'summary' ? null : h(Card, ownerProps))))
        } catch (error) {
          console.error('[dsh-aux-failover] plugin page card registration failed:', error)
        }
      },
    }
  },
})
