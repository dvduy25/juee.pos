'use client';

import { useLanguage } from '@/i18n/language';
import { useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { BusinessDialog } from '@/components/business-dialog';
import { useAction } from '@/hooks/use-business';
import { submit } from '@/lib/format';
import type { Product, RecipeIngredient } from '@/types/catalog';
import { WarehousePicker } from './warehouse';

export function readDishIngredients(form: FormData, prefix = '') {
  const quantities = form.getAll(prefix + 'ingredientQuantity');
  return form.getAll(prefix + 'ingredientId').map((id, index) => ({ itemId: String(id), quantity: String(quantities[index] ?? '') }));
}

function IngredientRow({ item, prefix, remove }: { item?: RecipeIngredient; prefix: string; remove?: () => void }) {
  const { t } = useLanguage();
  const [unit, setUnit] = useState(item?.unit);
  return <div className="dish-ingredient-line">
    <WarehousePicker ingredient fieldName={prefix + 'ingredientId'} onSelect={item => setUnit(item.unit)}
      initial={item && { id: item.itemId, name: item.name ?? 'Nguyên liệu', unit: item.unit ?? '' }}/>
    <label>{t("Lượng cho một phần")}{unit ? ` (${unit})` : ''}<input name={prefix + 'ingredientQuantity'} type="number"
      min="0.001" max="999999999.999" step="0.001" defaultValue={item ? item.quantity / 1000 : undefined} required/></label>
    {remove && <button type="button" className="plain" onClick={remove}><X size={15} aria-hidden="true"/> {t("Bỏ nguyên liệu")}</button>}
  </div>;
}

export function DishIngredientsFields({ initial = [], disabled = false, prefix = '' }: {
  initial?: RecipeIngredient[]; disabled?: boolean; prefix?: string;
}) {
  const { t } = useLanguage();
  const [rows, setRows] = useState(() => (initial.length ? initial : [undefined]).map((item, id) => ({ id, item })));
  const nextRow = useRef(rows.length);
  return <fieldset className="dish-ingredients" hidden={disabled} disabled={disabled}>
    <legend>{t("Định lượng nguyên liệu cho một phần")}</legend>
    {rows.map(({ id, item }) => <IngredientRow key={id} item={item} prefix={prefix}
      remove={rows.length > 1 ? () => setRows(current => current.filter(row => row.id !== id)) : undefined}/>)}
    <button type="button" className="plain" disabled={rows.length >= 30} onClick={() => {
      const id = nextRow.current++;
      setRows(current => [...current, { id, item: undefined }]);
    }}><Plus size={16} aria-hidden="true"/> {t("Thêm nguyên liệu")}</button>
  </fieldset>;
}

export function DishRecipeDialog({ product, close, saved }: { product: Product; close: () => void; saved: () => void }) {
  const { t } = useLanguage();
  const action = useAction();
  return <BusinessDialog title={t("Định lượng nguyên liệu · {0}", product.name)} close={close}
    pending={action.pending} className="dish-editor-dialog">
    <form onSubmit={event => submit(event, async form => {
      const result = await action.send(`/products/${product.id}/recipe`, { ingredients: readDishIngredients(form) }, { method: 'PATCH' });
      if (result) saved();
    })}>
      <DishIngredientsFields initial={product.ingredients}/>
      {action.feedback}
      <div className="dish-editor-actions">
        <button type="submit" className="button" disabled={action.pending}>{action.pending ? t("Đang lưu…") : t("Lưu định lượng")}</button>
      </div>
    </form>
  </BusinessDialog>;
}
