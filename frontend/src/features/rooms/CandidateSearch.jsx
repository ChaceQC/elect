import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, RefreshCw } from 'lucide-react'
import { apiClient } from '../../api/client.js'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { useSession } from '../auth/SessionProvider.jsx'
import { useNow } from '../../hooks/useNow.js'
import { serverNow } from '../../lib/dates.js'
import { abortableDelay } from '../../lib/abortableDelay.js'

/** @typedef {import('../../api/generated').components['schemas']['Candidates']} Candidates */
/** @typedef {import('../../api/generated').components['schemas']['Candidate']} Candidate */
/** @typedef {import('../../api/generated').components['schemas']['FilterChoice']} Choice */
/** @typedef {import('../../api/generated').components['schemas']['FilterChoices']} Choices */

/** @param {{onBind?: (candidate: Candidate)=>void, initiallyOpen?: boolean}} props */
export function CandidateSearch({ onBind, initiallyOpen = false } = {}) {
  const { user } = useSession()
  const [opened, setOpened] = useState(initiallyOpen)
  const [building, setBuilding] = useState(/** @type {Choice|null} */ (null))
  const [floor, setFloor] = useState(/** @type {Choice|null} */ (null))
  const [room, setRoom] = useState(/** @type {Choice|null} */ (null))
  const [input, setInput] = useState('')
  const lastRequest = useRef(0)
  const searchInputRef = useRef(/** @type {HTMLInputElement|null} */ (null))
  const confirmRef = useRef(/** @type {HTMLDivElement|null} */ (null))
  const now = serverNow(useNow())

  const level = !building ? 'buildings' : !floor ? 'floors' : 'rooms'
  const prevLevel = useRef(level)
  const labels = { buildings: '楼栋', floors: '楼层', rooms: '房间' }

  useEffect(() => {
    if (!opened) return
    if (prevLevel.current !== level) {
      prevLevel.current = level
      searchInputRef.current?.focus()
    }
  }, [level, opened])

  const choices = useQuery({
    queryKey: ['room-filters', user?.id, level, building?.id, floor?.id],
    enabled: !!user && opened,
    retry: false,
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams()
      if (building) params.set('building_id', building.id)
      if (floor) params.set('floor', floor.id)
      return /** @type {Choices} */ ((await apiClient.request(`/room-candidates/${level}?${params}`, { signal })).data)
    },
  })

  const candidate = useQuery({
    queryKey: ['candidates', user?.id, room?.id],
    enabled: !!user && !!room,
    retry: false,
    staleTime: 0,
    queryFn: async ({ signal }) => {
      await abortableDelay(Math.max(0, 1000 - (Date.now() - lastRequest.current)), signal)
      lastRequest.current = Date.now()
      return /** @type {Candidates} */ ((await apiClient.request(`/room-candidates?${new URLSearchParams({
        room_id: /** @type {Choice} */ (room).id, page: '1', page_size: '10',
      })}`, { signal })).data)
    },
  })

  const items = choices.data?.items.filter(item =>
    item.label.toLocaleLowerCase().includes(input.trim().toLocaleLowerCase())
  ) ?? []

  /** @param {Choice} item */
  function choose(item) {
    setInput('')
    if (level === 'buildings') {
      setBuilding(item)
      setFloor(null)
      setRoom(null)
    } else if (level === 'floors') {
      setFloor(item)
      setRoom(null)
    } else {
      setRoom(item)
    }
  }

  const selected = candidate.data?.items.find(item => item.room_id === room?.id)
  const candidateExpired = !!candidate.data && Date.parse(candidate.data.expires_at) <= now

  useEffect(() => {
    if (room) {
      confirmRef.current?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [room, selected?.candidate_id, candidate.isFetching, candidate.error, candidateExpired])

  return <section className="room-section" aria-label="新增学校绑定">
    {!opened ? (
      <button type="button" onClick={() => setOpened(true)}>选择寝室</button>
    ) : <>
      <nav className="filter-steps" aria-label="寝室筛选步骤">
        <button
          type="button"
          className={`quiet step-chip${level === 'buildings' ? ' step-current' : ''}`}
          aria-current={level === 'buildings' ? 'step' : undefined}
          onClick={() => { setBuilding(null); setFloor(null); setRoom(null); setInput('') }}
        >
          1. {building?.label ?? '选择楼栋'}
        </button>
        <ChevronRight size={14} aria-hidden="true" className="step-sep" />
        <button
          type="button"
          className={`quiet step-chip${level === 'floors' ? ' step-current' : ''}`}
          aria-current={level === 'floors' ? 'step' : undefined}
          disabled={!building}
          onClick={() => { setFloor(null); setRoom(null); setInput('') }}
        >
          2. {floor?.label ?? '选择楼层'}
        </button>
        <ChevronRight size={14} aria-hidden="true" className="step-sep" />
        <button
          type="button"
          className={`quiet step-chip${level === 'rooms' ? ' step-current' : ''}`}
          aria-current={level === 'rooms' ? 'step' : undefined}
          disabled={!floor}
          onClick={() => { setRoom(null); setInput('') }}
        >
          3. {room?.label ?? '选择房间'}
        </button>
      </nav>

      <div className="candidate-toolbar">
        <label className="search-label">
          搜索当前{labels[level]}列表
          <input
            ref={searchInputRef}
            value={input}
            maxLength={128}
            placeholder={`输入关键词筛选${labels[level]}`}
            onChange={event => setInput(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="quiet"
          disabled={choices.isFetching}
          onClick={() => { setRoom(null); void choices.refetch() }}
        >
          <RefreshCw className={choices.isFetching ? 'refresh-spinning' : undefined} size={14} aria-hidden="true" />
          刷新列表
        </button>
      </div>

      <div className="filter-list-box">
        {choices.isFetching && (
          <div className="filter-placeholder" role="status">
            <div className="skeleton-block filter-skeleton" />
            <div className="skeleton-block filter-skeleton" />
            <div className="skeleton-block filter-skeleton" />
            <p className="muted">正在加载{labels[level]}列表…</p>
          </div>
        )}
        {choices.error && !choices.isFetching && (
          <StatusBlock
            title={choices.error.message}
            tone="error"
            compact
            action={{ label: '重新获取列表', onClick: () => { void choices.refetch() } }}
          />
        )}
        {choices.data && !choices.isFetching && (
          items.length === 0 ? (
            <div className="filter-empty">
              <StatusBlock
                title={choices.data.items.length ? `没有匹配的${labels[level]}` : `当前条件下没有可选的${labels[level]}`}
                compact
              />
            </div>
          ) : (
            <ul className="filter-list">
              {items.map(item => {
                const isSelected = level === 'rooms' && room?.id === item.id
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      className={`quiet${isSelected ? ' selected' : ''}`}
                      aria-pressed={level === 'rooms' ? isSelected : undefined}
                      onClick={() => choose(item)}
                    >
                      {item.label}
                    </button>
                  </li>
                )
              })}
            </ul>
          )
        )}
      </div>

      {room && (
        <div ref={confirmRef} className="candidate-footer">
          {candidate.isFetching && <p className="muted" role="status">正在确认所选房间信息…</p>}
          {candidate.error && !candidate.isFetching && (
            <StatusBlock
              title={candidate.error.message}
              tone="error"
              compact
              action={{ label: '重新获取', onClick: () => { void candidate.refetch() } }}
            />
          )}
          {candidate.data && !candidate.isFetching && (
            candidateExpired ? (
              <StatusBlock
                title="房间信息已过期，请重新获取"
                tone="warning"
                compact
                action={{ label: '重新获取', onClick: () => { void candidate.refetch() } }}
              />
            ) : selected ? (
              <div className="selected-candidate">
                <div className="selected-candidate-info">
                  <span className="muted">已选寝室</span>
                  <strong>{selected.display_name}</strong>
                  {selected.already_bound && <p className="muted">该寝室已在你的绑定列表中。</p>}
                </div>
                <button
                  type="button"
                  disabled={selected.already_bound || !onBind}
                  onClick={() => onBind?.(Object.freeze({ ...selected }))}
                >
                  绑定该寝室
                </button>
              </div>
            ) : (
              <StatusBlock title="未能确认所选房间，请重新选择" tone="error" compact />
            )
          )}
        </div>
      )}
    </>}
  </section>
}
