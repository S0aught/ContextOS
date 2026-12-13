import { describe, expect, test } from 'vitest'
import {
  mergeCandidates,
  parseWebCandidate,
  removeCandidate,
  setGroupChecked,
  toggleCandidate,
  type SelectableCandidate
} from '../src/shared/resources'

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
