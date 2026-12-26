/** @typedef {import('../../api/generated').components['schemas']['Binding']} Binding */

/** @param {{
 * items: Binding[],
 * defaultBindingId?: string | null,
 * value: string,
 * onChange: (bindingId: string) => void,
 * label?: string,
 * }} props */
export function RoomSelector({ items, defaultBindingId = null, value, onChange, label = '查看寝室' }) {
  const hasUnknownValue = Boolean(value && !items.some(item => item.id === value))
  const shouldRender = items.length > 1 || (Boolean(value) && value !== (defaultBindingId ?? '')) || hasUnknownValue
  if (!shouldRender || items.length === 0) return null

  const current = items.find(item => item.id === value)
  const selectedLabel = current
    ? `${current.display_name}${current.id === defaultBindingId ? '（默认）' : ''}`
    : hasUnknownValue
      ? '未知寝室'
      : ''

  return <label className="room-picker">
    <span className="room-picker-label">{label}</span>
    <select
      value={value}
      title={selectedLabel || undefined}
      onChange={event => onChange(event.target.value)}
    >
      {hasUnknownValue && <option value={value} disabled>未知寝室（请重新选择）</option>}
      {items.map(binding => {
        const optionText = `${binding.display_name}${binding.id === defaultBindingId ? '（默认）' : ''}`
        return <option key={binding.id} value={binding.id}>{optionText}</option>
      })}
    </select>
  </label>
}

/** @param {{bindingId?: string | null, defaultBindingId?: string | null}} props */
export function RoomViewNote({ bindingId, defaultBindingId }) {
  if (!bindingId || !defaultBindingId || bindingId === defaultBindingId) return null
  return <p className="muted room-view-note">仅查看此寝室，不会更改默认寝室或监控目标。</p>
}
