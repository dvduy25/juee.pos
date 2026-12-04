'use client';

import { Printer, ScanBarcode } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { BusinessDialog } from '@/components/business-dialog';
import { useLanguage } from '@/i18n/language';
import { printReceipt } from '@/lib/format';
import { foodVariantLabel, type Product } from '@/types/catalog';

type Label = { code: string; name?: string };

export function printableBarcode(code?: string | null, internal?: string) {
  return code && /^[\x20-\x7e]+$/.test(code) ? code : internal;
}

export function ProductBarcodeButton({ product }: { product: Product }) {
  const { t } = useLanguage();
  const warehouseCode = printableBarcode(product.warehouseBarcode, product.warehouseInternalBarcode);
  const labels: Label[] = warehouseCode ? [{ code: warehouseCode, name: t("Mã chung của sản phẩm") }] : [];
  if (!warehouseCode || product.variants.length > 1) {
    for (const [index, variant] of product.variants.entries()) {
      const code = printableBarcode(product.warehouseItemId ? undefined : variant.barcode, variant.internalBarcode);
      if (code) labels.push({ code, name: foodVariantLabel(variant, index) });
    }
  }
  return <BarcodeLabelButton name={product.name} labels={labels}/>;
}

export function BarcodeLabelButton({ name, labels }: { name: string; labels: Label[] }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  if (!labels.length) return null;
  return <>
    <button type="button" className="plain" aria-haspopup="dialog" aria-label={t("Mã vạch của {0}", name)} onClick={() => setOpen(true)}>
      <ScanBarcode size={16} aria-hidden="true"/> {t("Mã vạch")}
    </button>
    {open && <BarcodeLabelDialog name={name} labels={labels} close={() => setOpen(false)}/>}
  </>;
}

function BarcodeLabelDialog({ name, labels, close }: { name: string; labels: Label[]; close: () => void }) {
  const { t } = useLanguage();
  const [selected, setSelected] = useState(labels[0].code);
  const label = labels.find(item => item.code === selected) ?? labels[0];
  const [preview, setPreview] = useState<{ code: string; src: string }>();
  const [error, setError] = useState('');
  const [printing, setPrinting] = useState(false);
  const printImage = useRef<HTMLImageElement>(null);
  const src = preview?.code === label.code ? preview.src : undefined;

  useEffect(() => {
    let obsolete = false;
    setError('');
    void import('jsbarcode').then(({ default: render }) => {
      if (obsolete) return;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      render(svg, label.code, { format: 'CODE128', width: 2, height: 74, margin: 22, displayValue: false });
      setPreview({ code: label.code, src: `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}` });
    }).catch(() => { if (!obsolete) setError('Không tạo được hình mã vạch. Bạn có thể nhập mã bên dưới.'); });
    return () => { obsolete = true; };
  }, [label.code]);

  async function print() {
    if (!src || printing) return;
    setError('');
    flushSync(() => setPrinting(true));
    try {
      await printImage.current?.decode();
      await printReceipt();
    } catch {
      setError('Không mở được trình in. Hãy bấm nút in để thử lại.');
    } finally {
      setPrinting(false);
    }
  }

  const title = t("Mã vạch của {0}", name);
  return <>
    <BusinessDialog title={title} close={close} pending={printing}>
      {labels.length > 1 && <label>{t("Chọn mã vạch")}<select value={label.code} disabled={printing}
        onChange={event => setSelected(event.currentTarget.value)}>
        {labels.map(item => <option key={item.code} value={item.code}>{item.name || item.code}</option>)}
      </select></label>}
      <div className="product-barcode-label">
        {src && <img src={src} alt={title}/>}
        <code>{label.code}</code>
      </div>
      <button type="button" className="button" disabled={!src || printing} onClick={() => void print()}>
        <Printer size={16} aria-hidden="true"/> {t("In tem mã vạch")}
      </button>
      {error && <p className="error" role="alert">{t(error)}</p>}
    </BusinessDialog>
    {printing && src && createPortal(<section className="print-receipt bill-print product-barcode-label product-barcode-print">
      <strong>{name}</strong>{labels.length > 1 && <span>{label.name}</span>}
      <img src={src} ref={printImage} alt={title}/><code>{label.code}</code>
    </section>, document.body)}
  </>;
}
