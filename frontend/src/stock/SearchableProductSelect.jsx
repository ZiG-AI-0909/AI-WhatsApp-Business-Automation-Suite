import { useId, useMemo, useState } from 'react'

export default function SearchableProductSelect({ label, options, value, onChange, placeholder = 'Search pipe products…' }) {
  const listId = useId()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const selected = options.find((option) => option.value === value)
  const visible = useMemo(() => {
    const term = query.trim().toLocaleLowerCase()
    return term ? options.filter((option) => option.label.toLocaleLowerCase().includes(term)) : options
  }, [options, query])

  return <div className="stock-product-picker" onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) {
      setOpen(false)
      setQuery('')
    }
  }}>
    <input
      role="combobox"
      aria-label={label}
      aria-expanded={open}
      aria-controls={listId}
      aria-autocomplete="list"
      autoComplete="off"
      placeholder={placeholder}
      value={open ? query : selected?.label || ''}
      onFocus={() => { setQuery(selected?.label || ''); setOpen(true) }}
      onChange={(event) => { setQuery(event.target.value); onChange(''); setOpen(true) }}
      onKeyDown={(event) => { if (event.key === 'Escape') { setOpen(false); setQuery('') } }}
    />
    {open && <div className="stock-product-options" id={listId} role="listbox" aria-label={`${label} options`}>
      {visible.length ? visible.map((option) => <button
        type="button"
        role="option"
        aria-selected={option.value === value}
        key={option.value}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => { onChange(option.value); setQuery(''); setOpen(false) }}
      >{option.label}</button>) : <p>No matching pipe products.</p>}
    </div>}
  </div>
}
