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
      sessionHelp: 'Session totals are rebuilt from recorded tool events. Statistics identify command types, not full command arguments.',
      globalHelp: 'Totals include recorded sessions and exclude inherited fork history to avoid counting the same events twice.',
      calls: 'Commands', compressed: 'Outputs reduced', tokens: 'Estimated tokens saved', bytes: 'Bytes saved',
      failures: 'Large outputs passed through', sessions: 'Sessions with activity', commandBreakdown: 'By command', command: 'Command',
      runs: 'Runs', reduced: 'Reduced', noActivity: 'No command statistics are available yet.',
    }
    const zh = {
      sessionTitle: 'Token 节省',
      globalTitle: 'TokenKiller 统计',
      sessionHeading: '本次对话',
      globalHeading: 'TokenKiller 统计',
      sessionHelp: '会话统计从已记录的工具事件重建。统计只记录命令类别，不保存完整命令参数。',
      globalHelp: '汇总已记录的会话；分支会话只计入分支后的事件，避免重复计算继承历史。',
      calls: '命令调用', compressed: '已压缩输出', tokens: '估算节省 Token', bytes: '节省字节',
      failures: '大型原样输出', sessions: '有活动的会话', commandBreakdown: '按命令分类', command: '命令',
      runs: '调用', reduced: '压缩', noActivity: '还没有可展示的命令统计。',
    }

    const emptyStats = { calls: 0, largeOutputs: 0, compressed: 0, skippedFailures: 0, skippedCapacity: 0, estimatedBytesSaved: 0, estimatedTokensSaved: 0, commands: [] }
    const panelStyle = { boxSizing: 'border-box', minHeight: '100%', padding: 20, display: 'grid', alignContent: 'start', gap: 18, color: 'var(--dsw-alias-label-primary)', overflow: 'auto' }
    const headingStyle = { margin: 0, fontSize: 20, fontWeight: 500, color: 'var(--dsw-alias-label-primary)' }
    const helpStyle = { margin: '6px 0 0', color: 'var(--dsw-alias-label-secondary)', fontSize: 13, lineHeight: 1.5 }
    const gridStyle = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(132px, 1fr))', gap: 10 }
    const cardStyle = { border: '0.5px solid var(--dsw-alias-border-l3)', borderRadius: 'var(--dsw-radius-lg)', padding: '12px 14px', minHeight: 64 }

    function MetricGrid({ stats, t, sessions }) {
      const metrics = [
        [t('calls'), stats.calls],
        [t('compressed'), stats.compressed],
        [t('tokens'), stats.estimatedTokensSaved],
        [t('bytes'), stats.estimatedBytesSaved],
        [t('failures'), stats.skippedFailures + stats.skippedCapacity],
      ]
      if (sessions !== undefined) metrics.push([t('sessions'), sessions])
      return h('div', { style: gridStyle }, ...metrics.map(([label, value]) => h('div', { key: label, style: cardStyle },
        h('div', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 12 } }, label),
        h('div', { style: { marginTop: 6, fontSize: 21, fontVariantNumeric: 'tabular-nums' } }, Number(value || 0).toLocaleString()),
      )))
    }

    function CommandTable({ commands, t }) {
      if (!commands.length) return h('p', { style: helpStyle }, t('noActivity'))
      const cell = { padding: '8px 6px', borderBottom: '0.5px solid var(--dsw-alias-border-l3)', textAlign: 'start' }
      return h('div', { style: { overflowX: 'auto' } },
        h('h3', { style: { margin: '0 0 8px', fontSize: 14 } }, t('commandBreakdown')),
        h('table', { style: { width: '100%', borderCollapse: 'collapse', fontSize: 13 } },
          h('thead', null, h('tr', null,
            ...[t('command'), t('runs'), t('reduced'), t('bytes')].map(label => h('th', { key: label, style: { ...cell, color: 'var(--dsw-alias-label-secondary)', fontWeight: 500 } }, label)),
          )),
          h('tbody', null, ...commands.map(item => h('tr', { key: item.name },
            h('td', { style: { ...cell, fontFamily: 'ui-monospace, SFMono-Regular, monospace' } }, item.name),
            h('td', { style: cell }, Number(item.calls || 0).toLocaleString()),
            h('td', { style: cell }, Number(item.compressed || 0).toLocaleString()),
            h('td', { style: cell }, Number(item.estimatedBytesSaved || 0).toLocaleString()),
          ))),
        ),
      )
    }

    function SessionStatsView(props) {
      const t = props.t
      const stats = props.useProjection('tokenkillerStats') || emptyStats
      return h('section', { style: panelStyle },
        h('header', null, h('h2', { style: headingStyle }, t('sessionHeading')), h('p', { style: helpStyle }, t('sessionHelp'))),
        h(MetricGrid, { stats, t }),
        h(CommandTable, { commands: stats.commands || [], t }),
      )
    }

    function addStats(total, stats) {
      if (!stats) return total
      for (const key of ['calls', 'largeOutputs', 'compressed', 'skippedFailures', 'skippedCapacity', 'inputBytes', 'outputBytes', 'estimatedBytesSaved', 'estimatedTokensSaved']) {
        total[key] += Number(stats[key] || 0)
      }
      for (const command of stats.commands || []) {
        let item = total.commands.get(command.name)
        if (!item) { item = { name: command.name, calls: 0, compressed: 0, inputBytes: 0, outputBytes: 0, estimatedBytesSaved: 0 }; total.commands.set(command.name, item) }
        for (const key of ['calls', 'compressed', 'inputBytes', 'outputBytes', 'estimatedBytesSaved']) item[key] += Number(command[key] || 0)
      }
      return total
    }

    function GlobalStatsPage(props) {
      const t = props.t
      const list = props.useSessions(state => state)
      const byId = list?.byId || {}
      const ids = list?.ids || []
      const total = { ...emptyStats, inputBytes: 0, outputBytes: 0, commands: new Map() }
      let activeSessions = 0
      for (const id of ids) {
        const stats = byId[id]?.projectionValues?.tokenkillerStats
        if (!stats) continue
        if (stats.calls > 0) activeSessions++
        addStats(total, stats)
      }
      total.commands = [...total.commands.values()].sort((a, b) => b.estimatedBytesSaved - a.estimatedBytesSaved)
      return h('section', { style: { ...panelStyle, maxWidth: 1040, margin: '0 auto', paddingTop: 'max(24px, var(--dsh-frame-top-clearance, 0px))' } },
        h('header', null, h('h1', { style: headingStyle }, t('globalHeading')), h('p', { style: helpStyle }, t('globalHelp'))),
        h(MetricGrid, { stats: total, t, sessions: activeSessions }),
        h(CommandTable, { commands: total.commands, t }),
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
