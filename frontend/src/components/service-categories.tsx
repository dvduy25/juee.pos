'use client';

import { useId, useState, type ReactNode } from 'react';
import { useData } from '@/hooks/use-business';
import { useLanguage } from '@/i18n/language';
import type { Category, DisplayOrder } from '@/types/catalog';

type Item = { id: string; categoryId?: string | null; displayOrder?: DisplayOrder | null };
type Group<T> = { id: string; name?: string; items: T[] };

function groupByCategory<T extends Item>(items: readonly T[] | undefined, categories: readonly Category[], fallback?: (item: T) => string) {
  const groups = new Map<string, Group<T>>(categories.map(category => [category.id, { ...category, items: [] }]));
  const normalize = (name: string) => name.trim().normalize('NFC').toLocaleLowerCase('vi');
  const byName = new Map(categories.map(category => [normalize(category.name), category.id]));
  const uncategorized: Group<T> = { id: 'uncategorized', items: [] };
  for (const item of items ?? []) {
    const name = item.categoryId === undefined ? fallback?.(item) : undefined;
    const id = item.categoryId ?? (name && (byName.get(normalize(name)) ?? `name:${normalize(name)}`));
    if (!id) {
      uncategorized.items.push(item);
      continue;
    }
    let group = groups.get(id);
    if (!group) {
      group = name ? { id, name, items: [] } : uncategorized;
      if (name) groups.set(id, group);
    }
    group.items.push(item);
  }
  return [...groups.values(), uncategorized].filter(group => group.items.length).map(group => {
    const rank = (item: T) => item.displayOrder?.group === group.id ? item.displayOrder.position : Number.MAX_SAFE_INTEGER;
    return { ...group, items: group.items.sort((a, b) => rank(a) - rank(b)) };
  });
}

export function CategoryField({ categoryId }: { categoryId?: string | null }) {
  const { t } = useLanguage();
  const query = useData<Category[]>('/categories');
  const [selected, setSelected] = useState(categoryId ?? '');
  return <label>{t("Danh mục hiển thị")}
    <select name="categoryId" value={selected} onChange={event => setSelected(event.target.value)}>
      <option value="">{t("Chưa phân loại")}</option>
      {selected && !query.data?.some(category => category.id === selected) && <option value={selected}>{t("Danh mục hiện tại")}</option>}
      {query.data?.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
    </select>
  </label>;
}

type Items<T> = { items?: readonly T[]; fallback?: (item: T) => string; children: (item: T) => ReactNode };

export function CategoryOptions<T extends Item>({ items, fallback, children }: Items<T>) {
  const { t } = useLanguage();
  const query = useData<Category[]>('/categories', 15000);
  return groupByCategory(items, query.data ?? [], fallback).map(group =>
    <optgroup key={group.id} label={group.name ?? t("Chưa phân loại")}>
      {group.items.map(item => <option key={item.id} value={item.id}>{children(item)}</option>)}
    </optgroup>);
}

export function CategorySections<T extends Item>({ items, fallback, grid, children }: Items<T> & { grid: string }) {
  const { t } = useLanguage();
  const id = useId();
  const query = useData<Category[]>('/categories', 15000);
  const groups = groupByCategory(items, query.data ?? [], fallback);
  return groups.length > 0 && <div className="service-category-list">
    {groups.map((group, index) => {
      const heading = `${id}-${index}`;
      return <section key={group.id} aria-labelledby={heading} className="service-category">
        <h3 id={heading}>{group.name ?? t("Chưa phân loại")}</h3>
        <div className={grid}>{group.items.map(children)}</div>
      </section>;
    })}
  </div>;
}
