import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Animated, Easing, Image, Modal, PanResponder, ScrollView, StyleSheet, Switch, Text, TextInput, TouchableOpacity, useWindowDimensions, View } from 'react-native'
import { Icon } from '@/components/common/Icon'
import { playList } from '@/core/player/player'
import {
  createList,
  removeUserList,
  updateUserList,
  updateUserListPosition,
  removeListMusics,
  updateListMusics,
  updateListMusicPosition,
} from '@/core/list'
import { updateSetting } from '@/core/common'
import { LIST_IDS } from '@/config/constant'
import { useSettingValue } from '@/store/setting/hook'
import listState from '@/store/list/state'
import playerState from '@/store/player/state'
import { getListMusicSync } from '@/utils/listManage'
import { getCachedMusicCover, loadMusicCover } from '@/utils/musicCover'
import { getUserLists } from '@/utils/data'
import { toast, confirmDialog } from '@/utils/tools'
import {
  enqueueCacheMusic,
  getCacheQueueState,
  subscribeCacheQueue,
  pauseCacheQueue,
  resumeCacheQueue,
  removeCacheQueueItem,
  clearFinishedCacheQueue,
  type CacheQueueState,
} from '@/core/musicCache/queue'
import {
  UNGROUPED_ID,
  clearCache,
  getCacheGroups,
  getCacheMaxSize,
  getCacheStats,
  removeCacheByGroup,
  setCacheMaxSize,
  type CacheGroup,
} from '@/core/musicCache'
import UserApiEditModal, { type UserApiEditModalType } from '@/screens/Home/Views/Setting/settings/Basic/UserApiEditModal'
import SettingPage from '@/screens/Home/Views/Setting'
import { handlePlay } from '@/components/OnlineList/listAction'
import { getQueueIndex, insertBatchAndPlay } from '@/core/player/playQueue'
import { AddToListModal, BatchEditButton, Chip, Empty, getSongsDurationText, HeaderBackText, ListActionBar, PagedSongList, SectionHeader, SectionShell, TrackRow, useBatchSelection, useCachedIds, usePlayerTick } from '../components'
import { RADIUS, SPACE, UI, setColorMode, useColorMode, useLayoutMode, type SquareColors } from '../tokens'
import { sq } from '../lang'

const formatSize = (bytes: number) => {
  if (bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / 1024 ** i).toFixed(i ? 1 : 0)} ${units[i]}`
}

type ListEntry = { id: string, name?: string }
const BUILTIN_IDS = ['default', 'love', 'temp', 'download']
/** 歌单行高（dp），用于拖拽排序换算位移到索引 */
const LIST_ROW_H = 52
/** 歌曲行高（dp），用于二级拖拽排序换算 */
const SONG_ROW_H = 64
/** 内置 default 列表显示为「播放历史」 */
export const DEFAULT_LIST_NAME = () => sq('playback_history')
const displayListName = (id: string, name?: string) =>
  id == 'default' ? DEFAULT_LIST_NAME() : (name ?? id)

/** 只存 key，渲染时经 sq() 取，避免模块级对象缓存住切换前的语言 */
const QUEUE_STATUS_KEY: Record<string, string> = {
  pending: 'cache_pending',
  running: 'cache_running',
  done: 'cache_done',
  skipped: 'cache_skipped',
  failed: 'cache_failed',
}
const queueStatusText = (status: string): string =>
  sq(QUEUE_STATUS_KEY[status] ?? 'cache_pending')

/** 歌单图标取歌单内第一首歌的封面，取不到时回退文件夹图标 */
const PlaylistCover = ({ listId, colors }: { listId: string, colors: SquareColors }) => {
  const first = getListMusicSync(listId)[0] as LX.Music.MusicInfoOnline | undefined
  const firstKey = first ? `${first.source}_${first.id}` : ''
  const [cover, setCover] = useState('')
  useEffect(() => {
    if (!first) { setCover(''); return }
    const cached = getCachedMusicCover(first)
    if (cached) { setCover(cached); return }
    let cancelled = false
    setCover('')
    void loadMusicCover(first).then(url => {
      if (!cancelled && url) setCover(url)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [firstKey, listId])
  return (
    <View style={styles.folderIcon}>
      {cover
        ? <Image source={{ uri: cover }} style={styles.playlistCover} resizeMode="cover" />
        : <Icon name="add_folder" color={colors.text2} size={20} />}
    </View>
  )
}

/** 我的歌单：两级页面（歌单列表 → 歌曲列表），编辑态统一套用 UI 全局默认尺寸 */
export const MyListView = memo(({ colors, isTablet, isCompact, onPlaySong, onGoDiscover, onLevelChange, registerBack }: {
  colors: SquareColors
  isTablet: boolean
  isCompact: boolean
  onPlaySong: () => void
  onGoDiscover: () => void
  /** 供 Square 顶栏决定左上角显示 ☰ 还是 ‹ */
  onLevelChange?: (level: 'lists' | 'songs') => void
  /** 把「返回歌单」交给 Square 顶栏左上角调用 */
  registerBack?: (fn: (() => void) | null) => void
}) => {
  usePlayerTick()
  const lists = listState.allList as unknown as ListEntry[]
  const [level, setLevel] = useState<'lists' | 'songs'>('lists')
  const [activeId, setActiveId] = useState(() => lists[0]?.id ?? 'love')
  const [selected, setSelected] = useState<string[]>([])
  const [editor, setEditor] = useState<{ mode: 'create' | 'rename' | 'songRename', value: string } | null>(null)
  const [batchMode, setBatchMode] = useState(false)
  const [addMusics, setAddMusics] = useState<LX.Music.MusicInfo[]>([])
  const [editing, setEditing] = useState(false)
  const songs = (getListMusicSync(activeId) ?? []) as LX.Music.MusicInfo[]
  const activeName = displayListName(activeId, lists.find(l => l.id == activeId)?.name)
  const cachedIds = useCachedIds()

  const clearSelection = () => setSelected([])
  const toggleSelect = (id: string) =>
    setSelected(s => s.includes(id) ? s.filter(x => x != id) : [...s, id])

  const openList = (id: string) => { setActiveId(id); setLevel('songs'); clearSelection() }
  const backToLists = useCallback(() => { setLevel('lists'); setSelected([]); setBatchMode(false) }, [])
  useEffect(() => { onLevelChange?.(level) }, [level, onLevelChange])
  useEffect(() => {
    registerBack?.(backToLists)
    return () => registerBack?.(null)
  }, [backToLists, registerBack])

  const handleCreate = () => {
    if (level == 'songs') {
      onGoDiscover()
      toast(sq('add_songs_hint'))
      return
    }
    setEditor({ mode: 'create', value: '' })
  }

  const handleDelete = () => {
    if (!selected.length) { toast(sq('select_items_to_delete')); return }
    void confirmDialog({ message: sq('confirm_delete_n', { n: selected.length }) }).then(async ok => {
      if (!ok) return
      if (level == 'lists') {
        const ids = selected.filter(id => !BUILTIN_IDS.includes(id))
        if (!ids.length) { toast(sq('builtin_cannot_delete')); return }
        await removeUserList(ids)
      } else {
        await removeListMusics(activeId, selected)
      }
      clearSelection()
    })
  }

  const handleRename = () => {
    if (selected.length != 1) { toast(sq('select_one_to_rename')); return }
    const id = selected[0]
    if (level == 'lists') {
      if (BUILTIN_IDS.includes(id)) { toast(sq('builtin_cannot_rename')); return }
      setEditor({ mode: 'rename', value: lists.find(l => l.id == id)?.name ?? '' })
    } else {
      setEditor({ mode: 'songRename', value: songs.find(m => m.id == id)?.name ?? '' })
    }
  }

  // 二级编辑态「缓存」：有选中曲目则缓存选中，否则缓存整张歌单
  const handleCacheSongs = () => {
    const picked = getSelected()
    const target = picked.length ? picked : songs
    const count = enqueueCacheMusic(target, { listId: activeId, listName: activeName })
    toast(count ? sq('cache_queued_hint', { n: count }) : sq('no_cacheable'))
  }
  const handleAddSelectedToList = () => {
    const picked = getSelected()
    if (!picked.length) { toast(sq('please_select_songs')); return }
    setAddMusics(picked)
  }

  // 一级歌单列表：编辑态的批量缓存、全选与拖拽排序
  const allListsSelected = lists.length > 0 && selected.length == lists.length
  const selectAllLists = () => setSelected(allListsSelected ? [] : lists.map(l => l.id))
  const handleCacheSelected = () => {
    if (!selected.length) { toast(sq('select_playlists_first')); return }
    const musics = selected.flatMap(id => (getListMusicSync(id) ?? []) as LX.Music.MusicInfo[])
    const count = enqueueCacheMusic(musics)
    toast(count ? sq('cache_queued_n', { n: count }) : sq('no_cacheable'))
  }
  // usePlayerTick 每秒重渲染，PanResponder 必须按 id 缓存，否则拖动途中实例被替换、手势中断
  const dragPanCache = useRef(new Map<string, ReturnType<typeof PanResponder.create>>())
  const dragOffsets = useRef(new Map<string, Animated.Value>())
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const getDragOffset = (id: string) => {
    let value = dragOffsets.current.get(id)
    if (!value) {
      value = new Animated.Value(0)
      dragOffsets.current.set(id, value)
    }
    return value
  }
  const getDragPan = (id: string) => {
    const cached = dragPanCache.current.get(id)
    if (cached) return cached
    const offset = getDragOffset(id)
    const responder = PanResponder.create({
      // capture 阶段抢手势 + 拒绝交出 responder，避免被 ScrollView 的滚动夺走
      onStartShouldSetPanResponderCapture: () => true,
      onMoveShouldSetPanResponderCapture: () => true,
      onPanResponderTerminationRequest: () => false,
      onShouldBlockNativeResponder: () => true,
      onPanResponderGrant: () => { setDraggingId(id); offset.setValue(0) },
      onPanResponderMove: (_e, g) => { offset.setValue(g.dy) },
      onPanResponderRelease: (_e, g) => {
        setDraggingId(null)
        offset.setValue(0)
        let steps = Math.round(g.dy / LIST_ROW_H)
        // 明显拖动但不足一行时至少移动一位，避免「看着动了、松手顺序没变」
        if (!steps && Math.abs(g.dy) > LIST_ROW_H * 0.35) steps = g.dy > 0 ? 1 : -1
        if (!steps) return
        if (BUILTIN_IDS.includes(id)) { toast(sq('builtin_cannot_reorder')); return }
        const userIds = (listState.userList as unknown as ListEntry[]).map(l => l.id)
        const fromIdx = userIds.indexOf(id)
        if (fromIdx < 0) { toast(sq('builtin_cannot_reorder')); return }
        const pos = Math.max(0, Math.min(userIds.length - 1, fromIdx + steps))
        void updateUserListPosition(pos, [id])
      },
      onPanResponderTerminate: () => { setDraggingId(null); offset.setValue(0) },
    })
    dragPanCache.current.set(id, responder)
    return responder
  }

  // 二级歌曲列表编辑态拖拽排序：与一级同样的手势策略，独立缓存避免歌单/歌曲 id 冲突
  const songsRef = useRef(songs)
  songsRef.current = songs
  const songPanCache = useRef(new Map<string, ReturnType<typeof PanResponder.create>>())
  const songOffsets = useRef(new Map<string, Animated.Value>())
  const getSongDragOffset = (id: string) => {
    let value = songOffsets.current.get(id)
    if (!value) {
      value = new Animated.Value(0)
      songOffsets.current.set(id, value)
    }
    return value
  }
  const getSongDragPan = (id: string) => {
    const cached = songPanCache.current.get(id)
    if (cached) return cached
    const offset = getSongDragOffset(id)
    const responder = PanResponder.create({
      // FlatList 场景下冒泡与 capture 都声明，避免中间层截胡
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onStartShouldSetPanResponderCapture: () => true,
      onMoveShouldSetPanResponderCapture: () => true,
      onPanResponderTerminationRequest: () => false,
      onShouldBlockNativeResponder: () => true,
      onPanResponderGrant: () => { console.log('[song-drag] grant', id); setDraggingId(id); offset.setValue(0) },
      onPanResponderMove: (_e, g) => { offset.setValue(g.dy) },
      onPanResponderRelease: (_e, g) => {
        console.log('[song-drag] release', id, g.dy)
        setDraggingId(null)
        offset.setValue(0)
        let steps = Math.round(g.dy / SONG_ROW_H)
        if (!steps && Math.abs(g.dy) > SONG_ROW_H * 0.35) steps = g.dy > 0 ? 1 : -1
        if (!steps) return
        const ids = songsRef.current.map(m => m.id)
        const fromIdx = ids.indexOf(id)
        if (fromIdx < 0) return
        const pos = Math.max(0, Math.min(ids.length - 1, fromIdx + steps))
        void updateListMusicPosition(activeId, pos, [id])
      },
      onPanResponderTerminate: () => { setDraggingId(null); offset.setValue(0) },
    })
    songPanCache.current.set(id, responder)
    return responder
  }

  // 批量编辑复用管理态的选中集合，避免两套复选状态
  const songIds = songs.map(m => m.id)
  const batch = {
    batchMode,
    setBatchMode,
    selected,
    toggle: toggleSelect,
    selectAll: (ids: string[]) => setSelected(ids),
    invert: (ids: string[]) => setSelected(s => ids.filter(id => !s.includes(id))),
    exit: () => { setBatchMode(false); clearSelection() },
  }
  const getSelected = () => songs.filter(m => selected.includes(m.id))
  const playAll = () => {
    if (!songs.length) return
    insertBatchAndPlay(songs)
    onPlaySong()
  }
  const deleteSelected = () => {
    if (!selected.length) { toast(sq('please_select_songs')); return }
    void confirmDialog({ message: sq('confirm_remove_n', { n: selected.length }) }).then(ok => {
      if (ok) void removeListMusics(activeId, selected)
      batch.exit()
    })
  }

  const submitEditor = async() => {
    if (!editor) return
    const name = editor.value.trim()
    if (!name) { setEditor(null); return }
    if (editor.mode == 'create') {
      await createList({ name })
    } else if (editor.mode == 'rename') {
      const raw = (listState.userList as unknown as ListEntry[]).find(l => l.id == selected[0])
      if (raw) await updateUserList([{ ...raw, name } as LX.List.UserListInfo])
    } else {
      const music = songs.find(m => m.id == selected[0])
      if (music) await updateListMusics([{ id: music.id, musicInfo: { ...music, name } as LX.Music.MusicInfo }])
    }
    setEditor(null)
    clearSelection()
  }

  return (
    <View style={{ flex: 1 }}>
      {level == 'lists'
        ? <View style={{ flex: 1, paddingTop: SPACE.lg, paddingHorizontal: SPACE.lg, paddingBottom: 0 }}>
            <SectionShell colors={colors} style={{ flex: 1, marginBottom: 0, paddingBottom: 0 }}>
              <SectionHeader
                colors={colors}
                title={sq('my_playlists')}
                hint={sq('lists_count', { n: lists.length })}
                right={editing
                  ? <HeaderBackText colors={colors} onPress={() => { setEditing(false); clearSelection() }} />
                  : <BatchEditButton colors={colors} onPress={() => setEditing(true)} />}
              />
              {editing
                ? <View style={styles.editActionRow}>
                    <TouchableOpacity onPress={selectAllLists} style={styles.selectAllBtn} accessibilityLabel={sq('select_all')}>
                      <Icon name={allListsSelected ? 'checkbox-marked' : 'checkbox-blank-outline'} color={colors.accent} size={18} />
                    </TouchableOpacity>
                    {([
                      [sq('create'), handleCreate],
                      [sq('delete'), handleDelete],
                      [sq('rename'), handleRename],
                      [sq('cache'), handleCacheSelected],
                    ] as const).map(([label, onPress]) => (
                      <TouchableOpacity key={label} onPress={onPress} style={[styles.editBtn, { backgroundColor: colors.surface2, borderColor: colors.line }]}>
                        <Text style={[styles.editBtnText, { color: colors.text }]}>{label}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                : null}
              <ScrollView style={{ flex: 1 }}>
                {lists.map(list => {
                  const count = (getListMusicSync(list.id) ?? []).length
                  const active = selected.includes(list.id)
                  const isDragging = draggingId == list.id
                  const rowBg = isDragging || active ? colors.accentSoft : 'transparent'
                  return (
                    <Animated.View
                      key={list.id}
                      collapsable={false}
                      style={[
                        styles.manageRow,
                        { borderBottomColor: colors.line, backgroundColor: rowBg },
                        editing
                          ? {
                              transform: [{ translateY: getDragOffset(list.id) }],
                              elevation: isDragging ? 4 : 0,
                              zIndex: isDragging ? 2 : 0,
                            }
                          : null,
                      ]}
                    >
                      {editing
                        ? <TouchableOpacity onPress={() => toggleSelect(list.id)} style={[styles.checkBox, styles.editCheckBox, { borderColor: colors.accent }]}>
                            <Text style={{ color: colors.accent, fontSize: 10 }}>{active ? '✓' : ''}</Text>
                          </TouchableOpacity>
                        : <PlaylistCover listId={list.id} colors={colors} />}
                      <TouchableOpacity onPress={() => editing ? toggleSelect(list.id) : openList(list.id)} style={{ flex: 1 }}>
                        <Text style={[styles.manageName, { color: colors.text }]}>{displayListName(list.id, list.name)}</Text>
                        <Text style={[styles.hint, { color: colors.text3 }]}>{sq('songs_count', { n: count })}</Text>
                      </TouchableOpacity>
                      {editing
                        ? <View {...getDragPan(list.id).panHandlers} collapsable={false} style={styles.dragHandle}>
                            <Icon name="menu" color={colors.text2} size={18} />
                          </View>
                        : null}
                    </Animated.View>
                  )
                })}
              </ScrollView>
            </SectionShell>
          </View>
        : <PagedSongList
            colors={colors}
            songs={songs as LX.Music.MusicInfoOnline[]}
            resetKey={activeId}
            expanded={batchMode}
            empty={<Empty colors={colors} text={sq('empty_playlist')} />}
            header={
              <SectionShell colors={colors} style={{ borderBottomLeftRadius: 0, borderBottomRightRadius: 0, marginBottom: 0 }}>
                <SectionHeader
                  colors={colors}
                  title={activeName}
                  right={<HeaderBackText colors={colors} onPress={batchMode ? batch.exit : backToLists} />}
                />
                {batchMode
                  ? <View style={styles.editActionRow}>
                      <TouchableOpacity onPress={() => batch.selectAll(songIds)} style={styles.selectAllBtn} accessibilityLabel={sq('select_all')}>
                        <Icon name={songIds.length > 0 && selected.length == songIds.length ? 'checkbox-marked' : 'checkbox-blank-outline'} color={colors.accent} size={18} />
                      </TouchableOpacity>
                      {([
                        [sq('delete'), deleteSelected],
                        [sq('cache'), handleCacheSongs],
                        [sq('added_to_playlist_acc'), handleAddSelectedToList],
                      ] as const).map(([label, onPress]) => (
                        <TouchableOpacity key={label} onPress={onPress} style={[styles.editBtn, { backgroundColor: colors.surface2, borderColor: colors.line }]}>
                          <Text style={[styles.editBtnText, { color: colors.text }]}>{label}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  : <View style={styles.playAllBlock}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', width: '100%' }}>
                        <TouchableOpacity onPress={playAll} style={styles.playAllRow}>
                          <View style={[styles.playAllIcon, { backgroundColor: colors.accent }]}><Text style={styles.playAllIconText}>▶</Text></View>
                          <Text style={{ color: colors.text, fontSize: 16, fontWeight: '600' }}>{sq('play_all')}</Text>
                        </TouchableOpacity>
                        <BatchEditButton colors={colors} onPress={() => batch.setBatchMode(true)} />
                      </View>
                      <Text style={[styles.playAllSubSmall, { color: colors.text3 }]}>
                        {sq('songs_duration', { n: songs.length, d: getSongsDurationText(songs) })}
                      </Text>
                    </View>}
              </SectionShell>
            }
            renderRow={(music, index) => {
              const active = selected.includes(music.id)
              const isDragging = draggingId == music.id
              return (
                <Animated.View
                  collapsable={false}
                  style={[
                    styles.manageRow,
                    { borderBottomColor: colors.line, backgroundColor: isDragging || active ? colors.accentSoft : 'transparent' },
                    batchMode
                      ? { transform: [{ translateY: getSongDragOffset(music.id) }], elevation: isDragging ? 4 : 0, zIndex: isDragging ? 2 : 0 }
                      : null,
                  ]}
                >
                  {batchMode
                    ? <TouchableOpacity onPress={() => toggleSelect(music.id)} style={[styles.checkBox, styles.editCheckBox, { borderColor: colors.accent }]}>
                        <Text style={{ color: colors.accent, fontSize: 10 }}>{active ? '✓' : ''}</Text>
                      </TouchableOpacity>
                    : null}
                  <View style={{ flex: 1 }}>
                    <TrackRow
                      colors={colors}
                      index={index}
                      musicInfo={music}
                      isTablet={isTablet}
                      isCompact={isCompact}
                      textSize="small"
                      onPress={batchMode
                        ? () => toggleSelect(music.id)
                        : () => { handlePlay(music as LX.Music.MusicInfoOnline, songs, index); onPlaySong() }}
                      onCache={undefined}
                      cached={cachedIds.has(music.id)}
                    />
                  </View>
                  {batchMode
                    ? <View {...getSongDragPan(music.id).panHandlers} collapsable={false} style={styles.dragHandle}>
                        <Icon name="menu" color={colors.text2} size={18} />
                      </View>
                    : null}
                </Animated.View>
              )
            }}
          />}

      <Modal visible={!!editor} transparent animationType="fade" onRequestClose={() => setEditor(null)}>
        <View style={styles.modalMask}>
          <View style={[styles.modalCard, { backgroundColor: colors.surface }]}>
            <Text style={[styles.modalTitle, { color: colors.text }]}>
              {editor?.mode == 'create' ? sq('new_playlist') : sq('rename_playlist')}
            </Text>
            <TextInput
              style={[styles.modalInput, { color: colors.text, borderColor: colors.line, backgroundColor: colors.surface2 }]}
              value={editor?.value ?? ''}
              onChangeText={v => setEditor(e => e ? { ...e, value: v } : e)}
              placeholder={sq('input_name')}
              placeholderTextColor={colors.text3}
              autoFocus
            />
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
              <TouchableOpacity onPress={() => setEditor(null)} style={styles.modalBtn}>
                <Text style={{ color: colors.text2, fontSize: 14 }}>{sq('cancel')}</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => { void submitEditor() }} style={[styles.modalBtn, { backgroundColor: colors.accent, borderRadius: RADIUS.sm }]}>
                <Text style={{ color: '#fff', fontSize: 14 }}>{sq('confirm')}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <AddToListModal
        colors={colors}
        visible={addMusics.length > 0}
        musics={addMusics}
        onClose={() => { setAddMusics([]); batch.exit() }}
      />
    </View>
  )
})
MyListView.displayName = 'MyListView'

/** 缓存容量上限预设（MB），最后一项走手填 */
const CAPACITY_OPTIONS: Array<{ label: string, mb: number }> = [
  { label: '1G', mb: 1024 },
  { label: '2G', mb: 2048 },
  { label: '5G', mb: 5120 },
  { label: '10G', mb: 10240 },
  { label: '20G', mb: 20480 },
  { label: '40G', mb: 40960 },
]

/** 缓存管理（容量下拉预设 + 其他手填 + 按歌单分类删除） */
export const CacheView = memo(({ colors }: { colors: SquareColors }) => {
  const autoCache = useSettingValue('cache.auto')
  const [groups, setGroups] = useState<CacheGroup[]>([])
  const [stats, setStats] = useState({ count: 0, totalSize: 0 })
  const [maxSize, setMaxSize] = useState('1024')
  const [draft, setDraft] = useState('1024')
  const [capacityOpen, setCapacityOpen] = useState(false)
  const [customMode, setCustomMode] = useState(false)
  const [nameMap, setNameMap] = useState<Record<string, string>>({ default: DEFAULT_LIST_NAME(), love: sq('my_favorite') })
  const [queue, setQueue] = useState<CacheQueueState>(getCacheQueueState)

  const load = useCallback(async() => {
    const [g, s, m, lists] = await Promise.all([getCacheGroups(), getCacheStats(), getCacheMaxSize(), getUserLists()])
    const names: Record<string, string> = { default: DEFAULT_LIST_NAME(), love: sq('my_favorite') }
    for (const l of lists) names[l.id] = l.name
    setNameMap(names)
    setGroups(g)
    setStats(s)
    setMaxSize(String(m))
    setDraft(String(m))
  }, [])

  useEffect(() => { void load() }, [load])
  useEffect(() => subscribeCacheQueue(setQueue), [])

  const applyMax = (mb: number) => {
    if (!Number.isFinite(mb) || mb < 16 || mb > 102400) {
      toast(sq('invalid_mb'))
      setDraft(maxSize)
      return
    }
    void setCacheMaxSize(mb).then(() => {
      setMaxSize(String(mb))
      setDraft(String(mb))
      setCapacityOpen(false)
      setCustomMode(false)
      toast(sq('cache_limit_set', { size: mb >= 1024 && mb % 1024 == 0 ? `${mb / 1024}G` : `${mb} MB` }))
      void load()
    })
  }
  const saveMax = () => applyMax(parseInt(draft))
  const currentMb = parseInt(maxSize)
  const capacityLabel = CAPACITY_OPTIONS.find(o => o.mb == currentMb)?.label
    ?? (customMode ? sq('other_custom') : `${maxSize} MB`)

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: SPACE.lg }}>
      <SectionShell colors={colors}>
        <SectionHeader
          colors={colors}
          title={sq('caching')}
          hint={`${queue.done}/${queue.total}${queue.paused ? sq('cache_paused') : ''}`}
          right={queue.items.length
            ? <View style={{ flexDirection: 'row' }}>
                <TouchableOpacity onPress={() => queue.paused ? resumeCacheQueue() : pauseCacheQueue()} style={styles.textBtn}>
                  <Text style={{ color: colors.accent, fontSize: 13 }}>{sq(queue.paused ? 'resume' : 'pause')}</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={clearFinishedCacheQueue} style={styles.textBtn}>
                  <Text style={{ color: colors.text3, fontSize: 13 }}>{sq('clear_completed')}</Text>
                </TouchableOpacity>
              </View>
            : undefined}
        />
        {queue.items.length
          ? queue.items.map(item => (
              <View key={item.key} style={[styles.groupRow, { borderBottomColor: colors.line }]}>
                <View style={{ flex: 1 }}>
                  <Text numberOfLines={1} style={[styles.groupName, { color: colors.text }]}>{item.name}</Text>
                  <Text style={[styles.hint, { color: colors.text3 }]}>{item.singer} · {queueStatusText(item.status)}</Text>
                </View>
                <TouchableOpacity onPress={() => removeCacheQueueItem(item.key)} style={styles.textBtn}>
                  <Text style={{ color: colors.danger, fontSize: 13 }}>{sq('remove')}</Text>
                </TouchableOpacity>
              </View>
            ))
          : <View style={styles.cacheEmpty}>
              <Text style={{ color: colors.text3, fontSize: 13 }}>{sq('no_cache_tasks')}</Text>
            </View>}
      </SectionShell>

      <SectionShell colors={colors}>
        <SectionHeader colors={colors} title={sq('cache_manager')} hint={sq('songs_duration', { n: stats.count, d: formatSize(stats.totalSize) })} />
        <View style={styles.settingRow}>
          <Text style={[styles.settingLabel, { color: colors.text }]}>{sq('auto_cache')}</Text>
          <Switch value={autoCache} onValueChange={v => updateSetting({ 'cache.auto': v })} />
        </View>
        <View style={styles.settingRow}>
          <Text style={[styles.settingLabel, { color: colors.text }]}>{sq('capacity_limit')}</Text>
          <TouchableOpacity onPress={() => setCapacityOpen(true)} style={[styles.input, { borderColor: colors.line, backgroundColor: colors.surface2, alignItems: 'center', justifyContent: 'center' }]}>
            <Text style={{ color: colors.text, fontSize: 14 }}>{capacityLabel}</Text>
          </TouchableOpacity>
        </View>
        {customMode
          ? <View style={styles.settingRow}>
              <Text style={[styles.settingLabel, { color: colors.text }]}>{sq('custom_mb')}</Text>
              <TextInput
                style={[styles.input, { color: colors.text, borderColor: colors.line, backgroundColor: colors.surface2 }]}
                value={draft}
                onChangeText={setDraft}
                keyboardType="numeric"
                maxLength={6}
              />
              <TouchableOpacity onPress={saveMax} style={[styles.smallBtn, { backgroundColor: colors.accent }]}>
                <Text style={styles.smallBtnText}>{sq('save')}</Text>
              </TouchableOpacity>
            </View>
          : null}
        <Text style={[styles.hint, { color: colors.text3 }]}>{sq('cache_tip')}</Text>
      </SectionShell>

      <Modal visible={capacityOpen} transparent animationType="fade" onRequestClose={() => setCapacityOpen(false)}>
        <View style={styles.modalMask}>
          <View style={[styles.modalCard, { backgroundColor: colors.surface }]}>
            <Text style={[styles.modalTitle, { color: colors.text }]}>{sq('cache_limit_title')}</Text>
            {CAPACITY_OPTIONS.map(o => (
              <TouchableOpacity key={o.label} onPress={() => applyMax(o.mb)} style={styles.modalItem}>
                <Text style={{ color: colors.text, fontSize: 14 }}>{o.label}（{o.mb} MB）</Text>
              </TouchableOpacity>
            ))}
            <TouchableOpacity onPress={() => { setCustomMode(true); setCapacityOpen(false) }} style={styles.modalItem}>
              <Text style={{ color: colors.accent, fontSize: 14 }}>{sq('other_manual_mb')}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setCapacityOpen(false)} style={[styles.modalBtn, { alignSelf: 'flex-end' }]}>
              <Text style={{ color: colors.text2, fontSize: 14 }}>{sq('cancel')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <SectionShell colors={colors}>
        <SectionHeader
          colors={colors}
          title={sq('by_playlist')}
          right={<TouchableOpacity onPress={() => {
            void confirmDialog({ message: sq('clear_all_confirm') }).then(ok => { if (ok) void clearCache().then(load) })
          }} style={styles.textBtn}><Text style={{ color: colors.danger, fontSize: 13 }}>{sq('clear_all')}</Text></TouchableOpacity>}
        />
        {groups.length
          ? groups.map(group => (
              <View key={group.id} style={[styles.groupRow, { borderBottomColor: colors.line }]}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.groupName, { color: colors.text }]}>
                    {group.id == UNGROUPED_ID ? sq('other') : (nameMap[group.id] ?? group.name)}
                  </Text>
                  <Text style={[styles.hint, { color: colors.text3 }]}>{sq('songs_duration', { n: group.count, d: formatSize(group.size) })}</Text>
                </View>
                <TouchableOpacity onPress={() => {
                  void removeCacheByGroup(group.id).then(load)
                }}>
                  <Text style={{ color: colors.accent, fontSize: 13 }}>{sq('clear')}</Text>
                </TouchableOpacity>
              </View>
            ))
          : <Empty colors={colors} text={sq('no_cache_songs')} />}
      </SectionShell>
    </ScrollView>
  )
})
CacheView.displayName = 'CacheView'

/** 精简设置：音源 / 音质 / 深浅色 / 高级设置入口 */
export const SettingView = memo(({ colors, onOpenAdvanced, onBack }: {
  colors: SquareColors
  onOpenAdvanced: () => void
  onBack: () => void
}) => {
  const apiModalRef = useRef<UserApiEditModalType>(null)

  const isDark = useColorMode()

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: SPACE.lg }}>
      <TouchableOpacity onPress={onBack} style={[styles.backBtn, { backgroundColor: colors.surface, borderColor: colors.line }]}>
        <Text style={{ color: colors.accent, fontSize: 14 }}>{sq('back')}</Text>
      </TouchableOpacity>
      <SectionShell colors={colors}>
        <SectionHeader
          colors={colors}
          title={sq('custom_source')}
          right={<TouchableOpacity onPress={() => (apiModalRef.current as any)?.show()} style={styles.textBtn}><Text style={{ color: colors.accent, fontSize: 13 }}>{sq('import_manage')}</Text></TouchableOpacity>}
        />
        <Text style={[styles.hint, { color: colors.text3 }]}>
          {sq('source_hint')}
        </Text>
      </SectionShell>

      <SectionShell colors={colors}>
        <SectionHeader colors={colors} title={sq('appearance')} />
        <View style={{ flexDirection: 'row' }}>
          <Chip colors={colors} label={sq('light')} active={!isDark} onPress={() => setColorMode(false)} />
          <Chip colors={colors} label={sq('dark')} active={isDark} onPress={() => setColorMode(true)} />
        </View>
      </SectionShell>

      <SectionShell colors={colors}>
        <SectionHeader colors={colors} title={sq('more')} />
        <TouchableOpacity onPress={onOpenAdvanced} style={[styles.smallBtn, { backgroundColor: colors.surface2, alignSelf: 'flex-start' }]}>
          <Text style={[styles.smallBtnText, { color: colors.text }]}>{sq('advanced_settings')}</Text>
        </TouchableOpacity>
      </SectionShell>
      <UserApiEditModal ref={apiModalRef} />
    </ScrollView>
  )
})
SettingView.displayName = 'SettingView'

/** 解析 LRC 时间轴，同一行多时间标签会展开成多行 */
const parseLrc = (lrc?: string | null): Array<{ time: number, text: string }> => {
  if (!lrc) return []
  const lines: Array<{ time: number, text: string }> = []
  const re = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g
  for (const raw of lrc.split('\n')) {
    const text = raw.replace(/\[[^\]]*\]/g, '').trim()
    if (!text) continue
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(raw)) !== null) {
      const frac = m[3] ? Number(`0.${m[3]}`) : 0
      lines.push({ time: Number(m[1]) * 60 + Number(m[2]) + frac, text })
    }
  }
  return lines.sort((a, b) => a.time - b.time)
}

/** 正在播放菜单：当前播放队列（temp 列表），按播放顺序展示当前歌与待播歌曲 */
export const PlayingQueueView = memo(({ colors }: { colors: SquareColors }) => {
  usePlayerTick()
  const raw = (getListMusicSync(LIST_IDS.TEMP) ?? []) as LX.Music.MusicInfoOnline[]
  const queueIndex = getQueueIndex()
  // 仅调整显示顺序：正在播放的歌始终在队首，播放过的沉到队尾；内部数组与播放器切歌逻辑不变
  const songs = raw.length ? [...raw.slice(queueIndex), ...raw.slice(0, queueIndex)] : []
  const cachedIds = useCachedIds()
  const batch = useBatchSelection()
  const { isTablet, isCompact } = useLayoutMode()
  const [addMusics, setAddMusics] = useState<LX.Music.MusicInfo[]>([])
  const ids = songs.map((m, i) => `${m.source}_${m.id}_${i}`)
  const getSelected = () => songs.filter((_m, i) => batch.selected.includes(ids[i]))

  const playAll = () => { if (raw.length) void playList(LIST_IDS.TEMP, queueIndex) }
  const playAt = (index: number) => {
    if (!raw.length) return
    void playList(LIST_IDS.TEMP, (queueIndex + index) % raw.length)
  }
  const cacheAll = () => {
    const n = enqueueCacheMusic(songs)
    toast(n ? sq('cache_queued_n', { n }) : sq('no_cacheable'))
  }
  const deleteSelected = () => {
    const picked = getSelected()
    if (!picked.length) { toast(sq('please_select_songs')); return }
    void confirmDialog({ message: sq('confirm_remove_queue_n', { n: picked.length }) }).then(ok => {
      if (ok) void removeListMusics(LIST_IDS.TEMP, picked.map(m => m.id))
      batch.exit()
    })
  }

  return (
    <View style={{ flex: 1, paddingTop: SPACE.lg, paddingHorizontal: SPACE.lg, paddingBottom: 0 }}>
      <SectionShell colors={colors} style={{ flex: 1, padding: 0, borderRadius: RADIUS.lg, marginBottom: 0 }}>
        <PagedSongList
          colors={colors}
          songs={songs}
          resetKey="playing_queue"
          expanded
          empty={<Empty colors={colors} text={sq('queue_empty')} />}
          header={
            <SectionShell colors={colors} style={{ borderBottomLeftRadius: 0, borderBottomRightRadius: 0, marginBottom: 0 }}>
              <SectionHeader
                colors={colors}
                title={sq('now_playing')}
                hint={sq('songs_count', { n: songs.length })}
                right={batch.batchMode ? <HeaderBackText colors={colors} onPress={batch.exit} /> : undefined}
              />
              <ListActionBar
                colors={colors}
                batch={batch}
                ids={ids}
                songs={songs}
                onPlayAll={playAll}
                onCacheAll={cacheAll}
                getSelected={getSelected}
                onAddToList={musics => setAddMusics(musics)}
                showDelete
                onDelete={deleteSelected}
              />
            </SectionShell>
          }
          renderRow={(music, index) => (
            <TrackRow
              colors={colors}
              index={index}
              musicInfo={music}
              isTablet={isTablet}
              isCompact={isCompact}
              textSize="small"
              onPress={() => playAt(index)}
              cached={cachedIds.has(music.id)}
              batchMode={batch.batchMode}
              selected={batch.selected.includes(ids[index])}
              onToggleSelect={() => batch.toggle(ids[index])}
            />
          )}
        />
        <AddToListModal
          colors={colors}
          visible={addMusics.length > 0}
          musics={addMusics}
          onClose={() => { setAddMusics([]); batch.exit() }}
        />
      </SectionShell>
    </View>
  )
})
PlayingQueueView.displayName = 'PlayingQueueView'

/** 正在播放：手机为下半圆旋转专辑 + 逐行歌词；平板为整圆唱片与歌词左右排列 */
export const NowPlayingView = memo(({ colors, onBack }: {
  colors: SquareColors
  onBack: () => void
}) => {
  usePlayerTick()
  const { isTablet } = useLayoutMode()
  const { width, height } = useWindowDimensions()
  const music = playerState.playMusicInfo.musicInfo as LX.Music.MusicInfo | null
  const rotate = useRef(new Animated.Value(0)).current

  // 专辑封面播放时匀速旋转、暂停时停下；easing 必须 linear，否则每圈末尾减速像卡顿
  useEffect(() => {
    const anim = Animated.loop(Animated.timing(rotate, {
      toValue: 1,
      duration: 16000,
      easing: Easing.linear,
      useNativeDriver: true,
    }))
    if (playerState.isPlay) anim.start()
    return () => anim.stop()
  }, [playerState.isPlay, rotate])

  const spin = rotate.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] })
  // 歌词取自播放器已加载的 LRC（lastLyric 只是桌面歌词单句，通常为空）
  const lines = useMemo(
    () => parseLrc(playerState.musicInfo.lrc || playerState.musicInfo.rawlrc),
    [playerState.musicInfo.lrc, playerState.musicInfo.rawlrc],
  )
  const nowPlayTime = playerState.progress.nowPlayTime
  const activeLine = useMemo(() => {
    let idx = -1
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].time <= nowPlayTime) idx = i
      else break
    }
    return idx
  }, [lines, nowPlayTime])
  const lyricScroll = useRef<ScrollView>(null)
  // 歌词放大后长句会换行，实际行高不再是固定值；按 onLayout 实测高度累加定位高亮行
  const lyricHeights = useRef<number[]>([])
  useEffect(() => { lyricHeights.current = [] }, [lines])
  useEffect(() => {
    if (activeLine < 0) return
    let y = 0
    for (let i = 0; i < activeLine; i++) y += (lyricHeights.current[i] ?? 52) + 16
    lyricScroll.current?.scrollTo({ y: Math.max(0, y - 60), animated: true })
  }, [activeLine, lines])
  const picUrl = playerState.musicInfo.pic
    ?? ((music?.meta as Record<string, any> | undefined)?.picUrl as string | undefined)

  // 平板唱片按窗口自适应（200~300dp），避免占满整列或过小；手机沿用固定 380 半圆
  const discSize = Math.max(200, Math.min(300, Math.round(Math.min(height * 0.42, width * 0.26))))

  const disc = (
    <Animated.View style={[
      styles.npDisc,
      { backgroundColor: colors.accentSoft, borderColor: colors.surface, transform: [{ rotate: spin }] },
      isTablet ? { width: discSize, height: discSize, borderRadius: discSize / 2, marginTop: 0 } : null,
    ]}>
      {picUrl
        ? <Image source={{ uri: picUrl }} style={styles.npCover} resizeMode="cover" />
        : <View style={[styles.npCover, { alignItems: 'center', justifyContent: 'center' }]}>
            <Text style={{ color: colors.accent, fontSize: 64 }}>♪</Text>
          </View>}
    </Animated.View>
  )
  const heading = <>
    <Text style={[styles.npName, { color: colors.text }]} numberOfLines={1}>{music?.name ?? sq('no_playing')}</Text>
    <Text style={[styles.npSinger, { color: colors.text3 }]} numberOfLines={1}>{music?.singer ?? ''}</Text>
  </>
  const lyrics = (
    <ScrollView ref={lyricScroll} style={styles.npLyric} contentContainerStyle={{ paddingVertical: SPACE.xl }}>
      {lines.length
        ? lines.map((line, i) => (
            <Text key={`${line.time}_${i}`} onLayout={e => { lyricHeights.current[i] = e.nativeEvent.layout.height }} style={[styles.npLyricText, {
              color: i == activeLine ? colors.accent : colors.text2,
              fontWeight: i == activeLine ? '600' : '400',
            }]}>{line.text}</Text>
          ))
        : <Text style={[styles.npLyricText, { color: colors.text2 }]}>{sq('no_lyrics')}</Text>}
    </ScrollView>
  )
  const collapse = (
    <TouchableOpacity onPress={onBack} style={[styles.npCollapse, { backgroundColor: colors.surface }]}>
      <Text style={[styles.npCollapseText, { color: colors.text }]}>{sq('collapse')}</Text>
    </TouchableOpacity>
  )

  // 平板：整圆唱片在左、歌名+歌词在右，两侧各占一列、垂直撑满
  if (isTablet) {
    return (
      <View style={[styles.npContainer, { backgroundColor: colors.bg, flexDirection: 'row', alignItems: 'stretch' }]}>
        <View style={styles.npTabletDiscCol}>{disc}</View>
        <View style={styles.npTabletLyricCol}>
          {heading}
          {lyrics}
        </View>
        {collapse}
      </View>
    )
  }

  return (
    <View style={[styles.npContainer, { backgroundColor: colors.bg }]}>
      <View style={styles.npHalf}>{disc}</View>
      {collapse}
      {heading}
      {lyrics}
    </View>
  )
})
NowPlayingView.displayName = 'NowPlayingView'

/** 高级设置：完整旧设置页（复杂功能不占主界面，但保留可用） */
export const AdvancedView = memo(({ colors, onBack }: { colors: SquareColors, onBack: () => void }) => (
  <View style={{ flex: 1 }}>
    <TouchableOpacity onPress={onBack} style={[styles.backBtn, { backgroundColor: colors.surface, borderColor: colors.line, margin: SPACE.lg }]}>
      <Text style={{ color: colors.accent, fontSize: 14 }}>{sq('back_to_settings')}</Text>
    </TouchableOpacity>
    <View style={{ flex: 1 }}><SettingPage /></View>
  </View>
))
AdvancedView.displayName = 'AdvancedView'

const styles = StyleSheet.create({
  settingRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: SPACE.sm },
  settingLabel: { flex: 1, fontSize: 14 },
  input: { borderWidth: 1, borderRadius: RADIUS.sm, width: 90, paddingHorizontal: SPACE.sm, paddingVertical: 5, fontSize: 14, marginRight: SPACE.sm },
  smallBtn: { minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: RADIUS.sm, paddingHorizontal: SPACE.md, paddingVertical: 7 },
  smallBtnText: { color: '#fff', fontSize: 13 },
  textBtn: { minHeight: 44, justifyContent: 'center', paddingHorizontal: SPACE.sm },
  cacheEmpty: { height: 72, alignItems: 'center', justifyContent: 'center' },
  hint: { fontSize: 12, lineHeight: 18 },
  groupRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: SPACE.md, borderBottomWidth: 1 },
  groupName: { fontSize: 14 },
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', marginBottom: SPACE.sm },
  actionBtn: { minHeight: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: RADIUS.sm, paddingHorizontal: SPACE.md, paddingVertical: 6, marginRight: SPACE.sm, marginBottom: SPACE.sm },
  actionBtnText: { fontSize: 13 },
  manageRow: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, paddingHorizontal: SPACE.sm },
  checkBox: { width: 22, height: 22, borderRadius: 11, borderWidth: 1, alignItems: 'center', justifyContent: 'center', marginRight: SPACE.md },
  headerBtn: { minHeight: UI.buttonMinHeight, justifyContent: 'center', paddingHorizontal: SPACE.sm },
  headerRight: { flexDirection: 'row', alignItems: 'center' },
  songBackBtn: { minHeight: UI.buttonMinHeight, justifyContent: 'center', paddingHorizontal: UI.buttonGap },
  playAllRow: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: SPACE.md, paddingVertical: SPACE.sm },
  playAllBlock: { width: '100%' },
  playAllSubSmall: { fontSize: 11, marginLeft: UI.iconButtonSize + SPACE.md, marginTop: 2, marginBottom: SPACE.xs },
  playAllIcon: { width: UI.iconButtonSize, height: UI.iconButtonSize, borderRadius: UI.iconButtonSize / 2, alignItems: 'center', justifyContent: 'center' },
  playAllIconText: { color: '#fff', fontSize: 16 },
  selectAllBtn: { width: UI.iconButtonSize, height: UI.iconButtonSize, alignItems: 'center', justifyContent: 'center', marginRight: UI.buttonGap },
  editActionRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'nowrap', marginBottom: SPACE.sm },
  editCheckBox: { width: UI.checkboxSize, height: UI.checkboxSize, borderRadius: UI.checkboxRadius, marginRight: SPACE.sm },
  editBtn: { flex: 1, minHeight: UI.buttonMinHeight, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: UI.buttonRadius, paddingHorizontal: UI.buttonPaddingH, marginLeft: UI.buttonGap },
  editBtnText: { fontSize: UI.buttonFontSize },
  folderIcon: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', marginRight: SPACE.md },
  // 与歌曲行封面完全一致：40×40 + RADIUS.sm
  playlistCover: { width: 40, height: 40, borderRadius: RADIUS.sm },
  dragHandle: { width: UI.dragHandleSize, height: UI.dragHandleSize, alignItems: 'center', justifyContent: 'center' },
  manageName: { fontSize: 13, paddingVertical: 10 },
  modalMask: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', alignItems: 'center', justifyContent: 'center' },
  modalCard: { width: '82%', borderRadius: RADIUS.lg, padding: SPACE.xl },
  modalTitle: { fontSize: 16, fontWeight: '600', marginBottom: SPACE.lg },
  modalInput: { borderWidth: 1, borderRadius: RADIUS.sm, paddingHorizontal: SPACE.md, paddingVertical: 8, fontSize: 14, marginBottom: SPACE.lg },
  modalBtn: { paddingHorizontal: SPACE.lg, paddingVertical: 8 },
  modalItem: { paddingVertical: SPACE.md, borderBottomWidth: 1, borderBottomColor: 'rgba(128,128,128,0.2)' },
  npContainer: { flex: 1, alignItems: 'center' },
  // 平板左右布局：左列整圆唱片、右列歌名+歌词
  npTabletDiscCol: { width: '42%', alignItems: 'center', justifyContent: 'center', paddingLeft: SPACE.xl },
  npTabletLyricCol: { flex: 1, alignItems: 'center', paddingRight: SPACE.xl, paddingTop: SPACE.lg },
  npHalf: { width: '100%', height: 190, alignItems: 'center', justifyContent: 'flex-start', overflow: 'hidden' },
  npDisc: { width: 380, height: 380, borderRadius: 190, marginTop: -190, borderWidth: 2, overflow: 'hidden' },
  npCover: { width: '100%', height: '100%' },
  npCollapse: { position: 'absolute', left: SPACE.lg, top: SPACE.lg, paddingHorizontal: SPACE.md, paddingVertical: 6, borderRadius: RADIUS.pill, zIndex: 2 },
  npCollapseText: { fontSize: 13 },
  npName: { fontSize: 22, fontWeight: '600', marginTop: SPACE.md, paddingHorizontal: SPACE.lg, textAlign: 'center' },
  npSinger: { fontSize: 13, marginTop: SPACE.sm, paddingHorizontal: SPACE.lg, textAlign: 'center' },
  npLyric: { flex: 1, width: '100%', marginTop: SPACE.xl, paddingHorizontal: SPACE.xl },
  // 横屏/竖屏同款：字号 28，行高/间距按字号等比缩减；不设 numberOfLines，长句自动换行
  npLyricText: { fontSize: 28, textAlign: 'center', lineHeight: 52, marginBottom: 16 },
  backBtn: { minHeight: 44, alignSelf: 'flex-start', paddingHorizontal: SPACE.lg, justifyContent: 'center', borderWidth: 1, borderRadius: RADIUS.sm, marginBottom: SPACE.lg },
})
