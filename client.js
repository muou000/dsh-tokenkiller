window.__ModuleLoader__.load({
  id: 'dsh-tokenkiller',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'tokenkiller'
    const en = {
      sessionTitle: 'Token savings',
      globalTitle: 'TokenKiller statistics',
      sessionHeading: 'This conversation',
      globalHeading: 'TokenKiller statistics',
      sessionHelp: 'Counts Bash and PowerShell commands. PTC context and selection estimates update when the outer call returns.',
      globalHelp: 'Totals cover sessions with statistics. Forks only include commands after the split.',
      calls: 'Commands', compressed: 'Outputs reduced', toolBytes: 'Tool compression', contextBytes: 'Context reduction', ptcBytes: 'PTC selection', tokens: 'Est. tokens saved',
      toolHint: 'Original → RTK display', contextHint: 'Original → final tool reply', ptcHint: 'RTK display → PTC reply',
      unit: 'bytes', metricHelp: 'These comparisons overlap. Do not add them. Context and PTC estimates use reply text and apportion shared replies by byte count.',
      tokenHint: 'The estimate uses four bytes per token of context reduction. Actual billed usage may differ.',
      loading: 'Loading sessions…', unavailable: 'Statistics are not available yet.', partial: 'Some sessions have no statistics yet. Totals include only loaded data.',
      failures: 'Large outputs passed through', unreduced: 'Kept raw', sessions: 'Active sessions', commandBreakdown: 'By command (bytes)', command: 'Command',
      runs: 'Runs', reduced: 'Reduced', noActivity: 'No Bash or PowerShell commands recorded yet.',
    }
    const zh = {
      sessionTitle: 'Token 节省',
      globalTitle: 'TokenKiller 统计',
      sessionHeading: '本次对话',
      globalHeading: 'TokenKiller 统计',
      sessionHelp: '按 Bash 和 PowerShell 命令统计，PTC 子调用在外层回复到达后结算上下文和筛选量。',
      globalHelp: '汇总有统计数据的会话，分支只计入分支后的命令。',
      calls: '命令调用', compressed: '已压缩输出', toolBytes: '工具压缩', contextBytes: '上下文减少', ptcBytes: 'PTC 筛选', tokens: '估算节省 Token',
      toolHint: '原文 → RTK 展示', contextHint: '原文 → 最终回复', ptcHint: 'RTK 展示 → PTC 回复',
      unit: '字节', metricHelp: '三项比较的起点不同，请勿相加。上下文和 PTC 筛选按工具回复的文本估算，多条命令共享回复时按字节分摊。',
      tokenHint: '按上下文每减少 4 字节估算 1 Token，实际用量以模型计费为准。',
      loading: '正在加载会话列表…', unavailable: '尚未收到统计数据。', partial: '部分会话的统计尚未就绪，汇总仅包含已加载的数据。',
      failures: '原样保留的大型输出', unreduced: '未压缩', sessions: '有命令的会话', commandBreakdown: '命令明细（字节）', command: '命令',
      runs: '调用', reduced: '压缩', noActivity: '尚无 Bash 或 PowerShell 命令记录。',
    }

    const emptyStats = { calls: 0, compressed: 0, skippedFailures: 0, skippedCapacity: 0, unreduced: 0, toolOutputBytesSaved: 0, modelContextBytesSaved: 0, ptcSelectionBytesSaved: 0 }
    const panelStyle = { boxSizing: 'border-box', minHeight: '100%', padding: 20, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', alignContent: 'start', gap: 18, color: 'var(--dsw-alias-label-primary)', overflow: 'auto' }
    const headingStyle = { margin: 0, fontSize: 20, fontWeight: 500, color: 'var(--dsw-alias-label-primary)' }
    const helpStyle = { margin: '6px 0 0', color: 'var(--dsw-alias-label-secondary)', fontSize: 13, lineHeight: 1.5 }
    const gridStyle = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(180px, 100%), 1fr))', gap: 10 }
    const cardStyle = { border: '1px solid var(--dsw-alias-border-l3)', borderRadius: 'var(--dsw-radius-lg)', padding: '12px 14px', minWidth: 0 }
    const number = value => Number.isFinite(value) ? value.toLocaleString() : '—'
    const metrics = [
      ['toolBytes', 'toolOutputBytesSaved', 'toolHint'],
      ['contextBytes', 'modelContextBytesSaved', 'contextHint'],
      ['ptcBytes', 'ptcSelectionBytesSaved', 'ptcHint'],
    ]

    function MetricGrid({ stats, t, sessions }) {
      const counts = [
        ['calls', stats.calls], ['compressed', stats.compressed],
        ['failures', stats.skippedFailures + stats.skippedCapacity],
        ['unreduced', stats.unreduced ?? 0],
        ['tokens', Number.isFinite(stats.modelContextBytesSaved) ? Math.floor(stats.modelContextBytesSaved / 4) : null],
      ]
      if (sessions !== undefined) counts.push(['sessions', sessions])
      return h('div', null,
        h('div', { style: gridStyle }, ...metrics.map(([label, key, hint]) => h('div', { key, style: cardStyle },
          h('div', { style: { fontSize: 13, fontWeight: 500 } }, t(label)),
          h('div', { style: { marginTop: 6, fontSize: 22, fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' } },
            number(stats[key]), ' ', h('span', { style: helpStyle }, t('unit'))),
          h('div', { style: helpStyle }, t(hint)),
        ))),
        h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px 20px', marginTop: 12, fontSize: 13 } },
          ...counts.map(([label, value]) => h('span', { key: label }, t(label), ' ',
            h('strong', { style: { fontVariantNumeric: 'tabular-nums' } }, number(value))))),
        h('p', { style: helpStyle }, t('metricHelp'), ' ', t('tokenHint')),
      )
    }

    function CommandTable({ commands, t }) {
      if (!commands.length) return h('p', { style: helpStyle }, t('noActivity'))
      const cell = { padding: '8px 6px', borderBottom: '0.5px solid var(--dsw-alias-border-l3)', whiteSpace: 'nowrap', textAlign: 'end', fontVariantNumeric: 'tabular-nums' }
      const columns = [['runs', 'calls'], ['reduced', 'compressed'], ['unreduced', 'unreduced'], ...metrics]
      return h('div', { style: { overflowX: 'auto' } },
        h('h3', { style: { margin: '0 0 8px', fontSize: 14 } }, t('commandBreakdown')),
        h('table', { style: { width: '100%', borderCollapse: 'collapse', fontSize: 13 } },
          h('thead', null, h('tr', null,
            ...['command', ...columns.map(([label]) => label)].map(label => h('th', { key: label, scope: 'col',
              style: { ...cell, textAlign: label === 'command' ? 'start' : 'end', color: 'var(--dsw-alias-label-secondary)', fontWeight: 500 } }, t(label))),
          )),
          h('tbody', null, ...commands.map(item => h('tr', { key: item.name },
            h('th', { scope: 'row', style: { ...cell, textAlign: 'start', fontWeight: 400, fontFamily: 'ui-monospace, SFMono-Regular, monospace' } }, item.name),
            ...columns.map(([, key]) => h('td', { key, style: cell }, number(item[key]))),
          ))),
        ),
      )
    }

    function StatsBody({ stats, t, sessions, loading, partial }) {
      if (loading || !stats) return h('p', { style: helpStyle, role: 'status' }, t(loading ? 'loading' : 'unavailable'))
      return h(React.Fragment, null,
        partial && h('p', { style: helpStyle, role: 'status' }, t('partial')),
        h(MetricGrid, { stats, t, sessions }),
        h(CommandTable, { commands: stats.commands, t }),
      )
    }

    function SessionStatsView(props) {
      const t = props.t
      const stats = props.useProjection('tokenkillerStats')
      return h('section', { style: panelStyle },
        h('header', null, h('h2', { style: headingStyle }, t('sessionHeading')), h('p', { style: helpStyle }, t('sessionHelp'))),
        h(StatsBody, { stats: hasMetrics(stats) ? stats : null, t }),
      )
    }

    function hasMetrics(stats) {
      return stats && metrics.every(([, key]) => Number.isFinite(stats[key]))
    }

    function addStats(total, stats) {
      const keys = ['calls', 'compressed', 'skippedFailures', 'skippedCapacity', 'unreduced', ...metrics.map(([, key]) => key)]
      for (const key of keys) total[key] += stats[key] ?? 0
      for (const row of stats.commands) {
        const item = total.commands.get(row.name) || { name: row.name }
        for (const key of keys) item[key] = (item[key] ?? 0) + (row[key] ?? 0)
        total.commands.set(row.name, item)
      }
    }

    function GlobalStatsPage(props) {
      const t = props.t
      const list = props.useSessions(state => state)
      const total = { ...emptyStats, commands: new Map() }
      let activeSessions = 0
      let missing = 0
      const ids = list?.ids ?? []
      for (const id of ids) {
        const stats = list.byId[id]?.projectionValues?.tokenkillerStats
        if (!hasMetrics(stats)) { missing++; continue }
        if (stats.calls > 0) activeSessions++
        addStats(total, stats)
      }
      total.commands = [...total.commands.values()].sort((a, b) => b.modelContextBytesSaved - a.modelContextBytesSaved)
      return h('section', { style: { ...panelStyle, maxWidth: 1040, margin: '0 auto', paddingTop: 'max(24px, var(--dsh-frame-top-clearance, 0px))' } },
        h('header', null, h('h1', { style: headingStyle }, t('globalHeading')), h('p', { style: helpStyle }, t('globalHelp'))),
        h(StatsBody, { stats: missing && missing === ids.length ? null : total, t, sessions: activeSessions,
          loading: !list || list.phase === 'pending', partial: missing > 0 }),
      )
    }

    function PanelIcon({ size = 18, active = false }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, opacity: active ? 1 : 0.86 },
        h('path', { d: 'M4 19V5M4 19h17M8 15l3-4 3 2 5-7' }),
        h('circle', { cx: 8, cy: 15, r: 1, fill: 'currentColor' }),
        h('circle', { cx: 11, cy: 11, r: 1, fill: 'currentColor' }),
        h('circle', { cx: 14, cy: 13, r: 1, fill: 'currentColor' }),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'dsh-tokenkiller: dictionaries')
        const t = ctx.locale.bind(NS)
        ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view', id: 'tokenkiller-stats', order: 20, locale: NS, label: () => t('sessionTitle'),
        }, SessionStatsView))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: 'tokenkiller', order: 80, locale: NS, label: () => t('globalTitle'),
        }, PanelIcon))
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main', key: 'tokenkiller', locale: NS,
        }, GlobalStatsPage))
      },
    }
  },
})
