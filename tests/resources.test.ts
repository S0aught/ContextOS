import { describe, expect, test } from 'vitest'
import type { RestorePreviewItem, Snapshot } from '../src/shared/api'
import {
  countSnapshotResources,
  filterSnapshots,
  formatDefaultSnapshotName,
  initialRestoreSelection,
  mergeCandidates,
  parseWebCandidate,
  reconcileRestoreSelection,
  removeCandidate,
  selectReadyRestoreItems,
  setGroupChecked,
  toggleCandidate,
  validateSnapshotName,
  type SelectableCandidate
} from '../src/shared/resources'

describe('快照默认命名、名称校验与搜索过滤', () => {
  test('按本地时间生成默认快照名并校验空白名称', () => {
    const sampleDate = new Date(2026, 11, 13, 14, 30, 0)
    expect(formatDefaultSnapshotName(sampleDate)).toBe('12 月 13 日 14:30')

    expect(validateSnapshotName('  网络实验报告 \n')).toEqual({
      ok: true,
      name: '网络实验报告'
    })
    expect(validateSnapshotName('   \n\t ')).toEqual({
      ok: false,
      error: '快照名称不能为空'
    })
  })

  test('支持按名称与下一步不区分大小写搜索，并正确统计三类资源数量', () => {
    const snapshots: Snapshot[] = [
      {
        id: 's-2',
        name: '网络实验报告',
        nextStep: '核对 Latency.csv 第 3 组的时间单位',
        createdAt: '2026-12-13T14:30:00.000Z',
        updatedAt: '2026-12-13T14:30:00.000Z',
        resources: [
          { id: 'r-1', kind: 'web', label: '参考 A', url: 'https://example.com/' },
          { id: 'r-2', kind: 'folder', label: '实验目录', path: '/Users/demo/实验' },
          {
            id: 'r-3',
            kind: 'file',
            label: 'latency.csv',
            path: '/Users/demo/实验/latency.csv',
            size: 42,
            mtimeMs: 1000
          }
        ]
      },
      {
        id: 's-1',
        name: '操作系统读书笔记',
        nextStep: '补充虚拟内存页表图示',
        createdAt: '2026-12-13T10:00:00.000Z',
        updatedAt: '2026-12-13T10:00:00.000Z',
        resources: [{ id: 'r-4', kind: 'web', label: 'OS Book', url: 'https://example.org/' }]
      }
    ]

    expect(countSnapshotResources(snapshots[0]!.resources)).toEqual({
      web: 1,
      folder: 1,
      file: 1
    })

    expect(filterSnapshots(snapshots, 'latency.csv').map(s => s.id)).toEqual(['s-2'])
    expect(filterSnapshots(snapshots, '读书笔记').map(s => s.id)).toEqual(['s-1'])
    expect(filterSnapshots(snapshots, '网络 第 3 组').map(s => s.id)).toEqual(['s-2'])
    expect(filterSnapshots(snapshots, '不存在的关键字')).toEqual([])
    expect(filterSnapshots(snapshots, '   ')).toHaveLength(2)
  })
})

describe('手动网页地址校验', () => {
  test('接受 http/https 并保留查询与片段，拒绝非网页协议与内嵌凭据', () => {
    expect(parseWebCandidate('  https://example.com/path?a=1#sec  ', ' 参考页 ')).toEqual({
      ok: true,
      resource: {
        kind: 'web',
        label: '参考页',
        url: 'https://example.com/path?a=1#sec'
      }
    })

    expect(parseWebCandidate('javascript:alert(1)').ok).toBe(false)
    expect(parseWebCandidate('file:///Users/test/a.csv').ok).toBe(false)
    expect(parseWebCandidate('chrome://extensions').ok).toBe(false)
    expect(parseWebCandidate('https://admin:123456@example.com/').ok).toBe(false)
    expect(parseWebCandidate('http://token@example.com/').ok).toBe(false)
    expect(parseWebCandidate('not a url').ok).toBe(false)
  })
})

describe('候选资料合并、去重与乱序返回状态保持', () => {
  test('取消勾选某项后，后续来源返回相同资源或手动重复添加都不会重新选中', () => {
    const initial = mergeCandidates(
      [],
      [
        { kind: 'web', label: '参考网页 1', url: 'https://example.com/' },
        { kind: 'web', label: '参考网页 2', url: 'https://example.org/' }
      ],
      'chrome'
    ).next

    const afterUncheck = toggleCandidate(initial, 'web:https://example.com/', false)
    expect(afterUncheck[0]?.checked).toBe(false)

    // 模拟重试采集再次返回同一网页 + 新网页
    const afterRetry = mergeCandidates(
      afterUncheck,
      [
        { kind: 'web', label: '参考网页 1（新标题）', url: 'https://example.com/' },
        { kind: 'web', label: '新增网页 3', url: 'https://example.net/' }
      ],
      'chrome'
    )

    expect(afterRetry.addedCount).toBe(1)
    expect(afterRetry.duplicateCount).toBe(1)
    expect(afterRetry.next.map(item => ({ key: item.key, checked: item.checked }))).toEqual([
      { key: 'web:https://example.com/', checked: false },
      { key: 'web:https://example.org/', checked: true },
      { key: 'web:https://example.net/', checked: true }
    ])
  })

  test('Finder 与 Chrome 乱序返回以及路径大小写区分', () => {
    let list: SelectableCandidate[] = []

    // 场景：Finder 先返回，用户紧接着手动添加 CSV，最后 Chrome 才返回
    list = mergeCandidates(
      list,
      [
        { kind: 'folder', label: 'Lab', path: '/Users/demo/Lab' },
        { kind: 'folder', label: 'lab', path: '/Users/demo/lab' }
      ],
      'finder'
    ).next
    expect(list).toHaveLength(2)

    list = mergeCandidates(
      list,
      [{ kind: 'file', label: 'latency.csv', path: '/Users/demo/Lab/latency.csv' }],
      'manual'
    ).next

    // 用户在 Chrome 返回前移除其中一个目录
    const dismissed = new Set<string>(['folder:/Users/demo/lab', 'web:https://dismissed.example/'])
    list = removeCandidate(list, 'folder:/Users/demo/lab')

    // Chrome 迟到返回，包含已移除项与有效项
    list = mergeCandidates(
      list,
      [
        { kind: 'web', label: '已移除网页', url: 'https://dismissed.example/' },
        { kind: 'web', label: '实验指导书', url: 'https://example.com/guide' }
      ],
      'chrome',
      dismissed
    ).next

    expect(list.map(item => item.key)).toEqual([
      'folder:/Users/demo/Lab',
      'file:/Users/demo/Lab/latency.csv',
      'web:https://example.com/guide'
    ])
  })

  test('按分组全选与取消全选只作用于目标类型', () => {
    const list = mergeCandidates(
      [],
      [
        { kind: 'web', label: '网页 A', url: 'https://example.com/' },
        { kind: 'folder', label: '实验目录', path: '/Users/demo/实验' },
        { kind: 'file', label: 'latency.csv', path: '/Users/demo/实验/latency.csv' }
      ],
      'manual'
    ).next

    const webUnchecked = setGroupChecked(list, 'web', false)
    expect(webUnchecked.map(item => item.checked)).toEqual([false, true, true])

    const webCheckedAgain = setGroupChecked(webUnchecked, 'web', true)
    expect(webCheckedAgain.map(item => item.checked)).toEqual([true, true, true])
  })
})

describe('恢复面板勾选策略：默认选择、全选可用项与重新检查状态对齐', () => {
  const sampleItems: RestorePreviewItem[] = [
    {
      resource: { id: 'w1', kind: 'web', label: '网页', url: 'https://example.com/' },
      status: 'ready',
      statusText: '合法网页',
      selectable: true,
      defaultChecked: true
    },
    {
      resource: {
        id: 'f-mod',
        kind: 'file',
        label: 'latency.csv',
        path: '/tmp/latency.csv',
        size: 30,
        mtimeMs: 100
      },
      status: 'modified',
      statusText: '可能已修改',
      reason: '文件大小与保存时不同，勾选后将打开当前版本',
      selectable: true,
      defaultChecked: false
    },
    {
      resource: {
        id: 'f-miss',
        kind: 'file',
        label: '补充说明.txt',
        path: '/tmp/补充说明.txt',
        size: 10,
        mtimeMs: 100
      },
      status: 'unavailable',
      statusText: '无法访问',
      reason: '文件不存在或已被移走',
      selectable: false,
      defaultChecked: false
    }
  ]

  test('默认仅勾选 ready 项，全选可用项不会自动勾选未经确认的已修改文件', () => {
    const initial = initialRestoreSelection(sampleItems)
    expect([...initial]).toEqual(['w1'])

    // 清空后点击“全选可用项”，仅 w1 被选上，f-mod 仍须单独确认
    const afterSelectReady = selectReadyRestoreItems(sampleItems, new Set())
    expect([...afterSelectReady]).toEqual(['w1'])

    // 用户若已手动勾选 f-mod，再点“全选可用项”会保留用户对 f-mod 的确认
    const keepConfirmed = selectReadyRestoreItems(sampleItems, new Set(['f-mod']))
    expect([...keepConfirmed]).toEqual(['w1', 'f-mod'])
  })

  test('重新检查只保留同一版本的手动确认', () => {
    const before = { ...sampleItems[1]!, modifiedVersion: '31:200' }
    const after = { ...before, modifiedVersion: '31:201' }
    const selected = new Set(['f-mod'])
    expect([...reconcileRestoreSelection([before], selected, [before])]).toEqual(['f-mod'])
    expect([...reconcileRestoreSelection([before], selected, [after])]).toEqual([])
  })

  test('重新检查时：恢复可用的文件自动选中，新发生修改的文件取消勾选待确认', () => {
    const prevSelected = new Set(['w1'])
    const nextItems: RestorePreviewItem[] = [
      sampleItems[0]!,
      // 原本缺失的 f-miss 被找回且未变化 -> 自动勾选
      {
        ...sampleItems[2]!,
        status: 'ready',
        statusText: '未发现变化',
        selectable: true,
        defaultChecked: true
      },
      // 新增一个从 ready 变为 modified 的项 -> 应自动取消勾选
      {
        resource: {
          id: 'w1-file',
          kind: 'file',
          label: '记录.txt',
          path: '/tmp/记录.txt',
          size: 12,
          mtimeMs: 200
        },
        status: 'modified',
        statusText: '可能已修改',
        selectable: true,
        defaultChecked: false
      }
    ]
    const prevWithReadyFile: RestorePreviewItem[] = [
      ...sampleItems,
      {
        resource: nextItems[2]!.resource,
        status: 'ready',
        statusText: '未发现变化',
        selectable: true,
        defaultChecked: true
      }
    ]
    const reconciled = reconcileRestoreSelection(
      prevWithReadyFile,
      new Set([...prevSelected, 'w1-file']),
      nextItems
    )
    expect([...reconciled]).toEqual(['w1', 'f-miss'])
  })
})
