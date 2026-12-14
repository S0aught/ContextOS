import { describe, expect, test } from 'vitest'
import type { Snapshot } from '../src/shared/api'
import {
  countSnapshotResources,
  filterSnapshots,
  formatDefaultSnapshotName,
  mergeCandidates,
  parseWebCandidate,
  removeCandidate,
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
