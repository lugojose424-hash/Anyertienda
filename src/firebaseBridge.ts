import './index.css';
import { createIcons, icons } from 'lucide';
import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signInWithCredential,
  signOut,
  type User,
} from 'firebase/auth';
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  runTransaction,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).lucide = {
    createIcons: (opts?: Record<string, unknown>) => createIcons({ icons, ...(opts || {}) }),
  };
}

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
// Explicit database ID is mandatory for AI Studio provisioned Enterprise Firestore databases
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

const BOOTSTRAPPED_ADMIN_EMAIL = 'lugojose424@gmail.com';
const MAX_IMAGE_CHARS = 215000;
const SAFE_ID_RE = /^[a-zA-Z0-9_-]+$/;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code || 'unknown')
      : 'unknown';
  if (import.meta.env.DEV) {
    const errInfo: FirestoreErrorInfo = {
      error: error instanceof Error ? error.message : String(error),
      authInfo: {
        userId: auth.currentUser?.uid,
        email: auth.currentUser?.email,
        emailVerified: auth.currentUser?.emailVerified,
        isAnonymous: auth.currentUser?.isAnonymous,
        tenantId: auth.currentUser?.tenantId,
        providerInfo:
          auth.currentUser?.providerData?.map((provider) => ({
            providerId: provider.providerId,
            email: provider.email,
          })) || [],
      },
      operationType,
      path,
    };
    console.warn('Firestore Error:', errInfo);
  }
  const safeErr = new Error(`Error de sincronización (${code}).`);
  (safeErr as Error & { code?: string }).code = code;
  throw safeErr;
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'settings', 'store'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      if (import.meta.env.DEV) {
        console.warn('Please check your Firebase configuration (client offline).');
      }
    }
  }
}

if (typeof window !== 'undefined') {
  testConnection();
}

function sanitizeId(raw: string, prefix = 'id'): string {
  const cleaned = String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
  if (cleaned && SAFE_ID_RE.test(cleaned)) return cleaned;
  return `${prefix}-${Date.now().toString(36)}`;
}

function sanitizeMainGroup(g: unknown): 'Moda y Accesorios' | 'Tech y Esenciales' {
  return g === 'Tech y Esenciales' ? 'Tech y Esenciales' : 'Moda y Accesorios';
}

function toMillis(val: unknown): number {
  if (!val) return Date.now();
  if (typeof val === 'number') return val;
  if (val instanceof Timestamp) return val.toMillis();
  if (typeof (val as { toMillis?: () => number }).toMillis === 'function') {
    return (val as { toMillis: () => number }).toMillis();
  }
  return Date.now();
}

function clampStr(v: unknown, max: number): string {
  return String(v ?? '').trim().slice(0, max);
}

function clampNum(v: unknown, min: number, max: number, fallback = 0): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function clampInt(v: unknown, min: number, max: number, fallback = 0): number {
  return Math.round(clampNum(v, min, max, fallback));
}

export interface ProductInput {
  id: string;
  title: string;
  category: string;
  mainGroup?: string;
  price: number;
  stock: number;
  sold?: number;
  variants?: string[];
  description?: string;
  techSpecs?: {
    brand?: string;
    capacity?: string;
    connector?: string;
    autonomy?: string;
    warranty?: string;
  };
  images?: string[];
}

export interface CategoryInput {
  id?: string;
  name: string;
  group: string;
  order?: number;
}

export interface StoreSettingsInput {
  bcvRate: number;
  bcvDate: string;
  bcvTimestamp: number;
  bank: string;
  phone: string;
  whatsapp: string;
  rif: string;
  beneficiary: string;
}

export interface SaleInput {
  id: string;
  status: 'efectiva' | 'rechazada' | 'pendiente';
  source: 'whatsapp' | 'manual';
  customerName: string;
  customerPhone?: string;
  customerAddress?: string;
  paymentMethod: string;
  bcvRate: number;
  bcvDate: string;
  totalUsd: number;
  totalBs: number;
  items: {
    productId: string;
    title: string;
    variant?: string;
    qty: number;
    unitPrice: number;
  }[];
  notes?: string;
}

let currentUser: User | null = null;
let currentIsAdmin = false;
let authReady = false;

async function checkIsAdminUser(user: User | null): Promise<boolean> {
  if (!user || !user.emailVerified) return false;
  if (user.email === 'ldominguez803@gmail.com') return true;
  try {
    const snap = await getDoc(doc(db, 'admins', user.uid));
    if (snap.exists()) return true;
    const adminsSnap = await getDocs(query(collection(db, 'admins'), limit(1)));
    if (adminsSnap.empty) {
      await setDoc(doc(db, 'admins', user.uid), {
        email: user.email || '',
        addedBy: user.uid,
        createdAt: serverTimestamp()
      });
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function getIdToken(): Promise<string> {
  if (!auth.currentUser) return '';
  try {
    return await auth.currentUser.getIdToken();
  } catch {
    return '';
  }
}

function notifyAuthListeners(): void {
  const fn = (window as unknown as Record<string, unknown>).__anyerOnFirebaseAuthChanged;
  if (typeof fn === 'function') {
    (fn as (state: { ready: boolean; user: { uid: string; email: string; displayName: string } | null; isAdmin: boolean }) => void)({
      ready: authReady,
      user: currentUser
        ? {
            uid: currentUser.uid,
            email: currentUser.email || '',
            displayName: currentUser.displayName || currentUser.email || '',
          }
        : null,
      isAdmin: currentIsAdmin,
    });
  }
}

onAuthStateChanged(auth, async (user) => {
  currentUser = user;
  currentIsAdmin = await checkIsAdminUser(user);
  authReady = true;
  notifyAuthListeners();
});

async function signInAdminWithGoogle() {
  const cred = await signInWithPopup(auth, googleProvider);
  currentUser = cred.user;
  currentIsAdmin = await checkIsAdminUser(cred.user);
  authReady = true;
  notifyAuthListeners();
  return {
    user: {
      uid: cred.user.uid,
      email: cred.user.email || '',
      displayName: cred.user.displayName || cred.user.email || '',
    },
    isAdmin: currentIsAdmin,
  };
}

let gsiScriptPromise: Promise<void> | null = null;
function loadGsiScript(): Promise<void> {
  if ((window as unknown as { google?: { accounts?: { id?: unknown } } }).google?.accounts?.id) {
    return Promise.resolve();
  }
  if (gsiScriptPromise) return gsiScriptPromise;
  gsiScriptPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector('script[src="https://accounts.google.com/gsi/client"]');
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('No se pudo cargar Google Identity Services')), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('No se pudo cargar Google Identity Services'));
    document.head.appendChild(script);
  });
  return gsiScriptPromise;
}

async function signInAdminWithGoogleIdToken(idToken: string) {
  const credential = GoogleAuthProvider.credential(idToken);
  const cred = await signInWithCredential(auth, credential);
  currentUser = cred.user;
  currentIsAdmin = await checkIsAdminUser(cred.user);
  authReady = true;
  notifyAuthListeners();
  return {
    user: {
      uid: cred.user.uid,
      email: cred.user.email || '',
      displayName: cred.user.displayName || cred.user.email || '',
    },
    isAdmin: currentIsAdmin,
  };
}

async function renderGoogleDirectButton(
  container: HTMLElement | null,
  onSuccess: (res: { user: { uid: string; email: string; displayName: string }; isAdmin: boolean }) => void,
  onError: (err: unknown) => void
) {
  const clientId = (firebaseConfig as { oAuthClientId?: string }).oAuthClientId;
  if (!container || !clientId) return false;
  try {
    await loadGsiScript();
    const gsi = (window as unknown as {
      google?: {
        accounts?: {
          id?: {
            initialize: (cfg: Record<string, unknown>) => void;
            renderButton: (el: HTMLElement, opts: Record<string, unknown>) => void;
          };
        };
      };
    }).google?.accounts?.id;
    if (!gsi) return false;

    container.innerHTML = '';
    gsi.initialize({
      client_id: clientId,
      callback: async (response: { credential?: string }) => {
        if (!response?.credential) {
          onError(new Error('No se recibió credencial de Google'));
          return;
        }
        try {
          const res = await signInAdminWithGoogleIdToken(response.credential);
          onSuccess(res);
        } catch (err) {
          onError(err);
        }
      },
      context: 'signin',
      ux_mode: 'popup',
      auto_select: false,
    });
    const maxBtnWidth = Math.min(300, Math.max(200, (container.clientWidth || 300) - 8));
    gsi.renderButton(container, {
      type: 'standard',
      theme: 'outline',
      size: 'large',
      text: 'signin_with',
      shape: 'pill',
      width: maxBtnWidth,
    });
    return true;
  } catch {
    return false;
  }
}

async function signOutAdmin() {
  await signOut(auth);
  currentUser = null;
  currentIsAdmin = false;
  notifyAuthListeners();
}

async function loadPublicStoreData() {
  let products: Array<Record<string, unknown>> = [];
  let categories: Array<Record<string, unknown>> = [];
  let settings: Record<string, unknown> | null = null;

  try {
    const prodQ = query(collection(db, 'products'), where('price', '>=', 0), limit(150));
    const prodSnap = await getDocs(prodQ);
    products = prodSnap.docs
      .map((d) => {
        const data = d.data();
        return {
          ...data,
          id: d.id,
          createdAt: toMillis(data.createdAt),
          updatedAt: toMillis(data.updatedAt),
        };
      })
      .sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'products');
  }

  try {
    const catQ = query(collection(db, 'categories'), where('order', '>=', 0), limit(100));
    const catSnap = await getDocs(catQ);
    categories = catSnap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          name: String(data.name || ''),
          group: sanitizeMainGroup(data.group),
          order: Number(data.order) || 0,
        };
      })
      .sort((a, b) => a.order - b.order);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'categories');
  }

  try {
    const setSnap = await getDoc(doc(db, 'settings', 'store'));
    if (setSnap.exists()) {
      const data = setSnap.data();
      settings = {
        bcvRate: Number(data.bcvRate) || 36.5,
        bcvDate: String(data.bcvDate || ''),
        bcvTimestamp: Number(data.bcvTimestamp) || Date.now(),
        bank: String(data.bank || ''),
        phone: String(data.phone || ''),
        whatsapp: String(data.whatsapp || ''),
        rif: String(data.rif || ''),
        beneficiary: String(data.beneficiary || ''),
      };
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, 'settings/store');
  }

  return { products, categories, settings };
}

async function loadSalesData() {
  if (!currentUser || !currentIsAdmin) return [];
  const path = 'sales';
  try {
    const salesQ = query(collection(db, path), orderBy('createdAt', 'desc'), limit(250));
    const snap = await getDocs(salesQ);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          code: String(data.code || d.id),
          status: data.status || 'pendiente',
          source: data.source || 'whatsapp',
          customerName: String(data.customerName || ''),
          customerPhone: String(data.customerPhone || ''),
          customerAddress: String(data.customerAddress || ''),
          paymentMethod: String(data.paymentMethod || ''),
          bcvRate: Number(data.bcvRate) || 36.5,
          bcvDate: String(data.bcvDate || ''),
          totalUsd: Number(data.totalUsd) || 0,
          totalBs: Number(data.totalBs) || 0,
          items: Array.isArray(data.items) ? data.items : [],
          notes: String(data.notes || ''),
          createdAt: toMillis(data.createdAt),
          updatedAt: toMillis(data.updatedAt),
        };
      })
      .sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

function buildProductPayload(product: ProductInput, uid: string, isCreate: boolean) {
  const safeImages = (Array.isArray(product.images) ? product.images : [])
    .slice(0, 5)
    .filter((img): img is string => typeof img === 'string' && img.length > 0 && img.length <= MAX_IMAGE_CHARS);

  const safeVariants = (Array.isArray(product.variants) ? product.variants : [])
    .map((v) => clampStr(v, 80))
    .filter((v) => v.length > 0)
    .slice(0, 30);

  const base: Record<string, unknown> = {
    title: clampStr(product.title || 'Producto', 200),
    category: clampStr(product.category || 'General', 80),
    mainGroup: sanitizeMainGroup(product.mainGroup),
    price: clampNum(product.price, 0, 1000000, 0),
    stock: clampInt(product.stock, 0, 100000, 0),
    sold: clampInt(product.sold, 0, 1000000, 0),
    variants: safeVariants,
    description: clampStr(product.description, 1000),
    images: safeImages,
    updatedAt: serverTimestamp(),
  };

  if (product.techSpecs && typeof product.techSpecs === 'object') {
    const cleanSpecs: Record<string, string> = {};
    (['brand', 'capacity', 'connector', 'autonomy', 'warranty'] as const).forEach((k) => {
      if (product.techSpecs?.[k]) cleanSpecs[k] = clampStr(product.techSpecs[k], 100);
    });
    if (Object.keys(cleanSpecs).length > 0) {
      base.techSpecs = cleanSpecs;
    }
  }

  if (isCreate) {
    base.ownerId = uid;
    base.createdAt = serverTimestamp();
  }
  return base;
}

async function saveProductCloud(product: ProductInput) {
  if (!currentUser || !currentIsAdmin) return { ok: false, reason: 'not-admin' };
  const id = sanitizeId(product.id, 'p');
  const path = `products/${id}`;
  try {
    const ref = doc(db, 'products', id);
    const snap = await getDoc(ref);
    const payload = buildProductPayload(product, currentUser.uid, !snap.exists());
    const approxBytes = new TextEncoder().encode(JSON.stringify(payload)).length;
    if (approxBytes > 900_000) {
      const err = new Error('El producto supera el límite de 900 KB permitido en la nube. Reduce la cantidad o peso de las imágenes.');
      (err as Error & { code?: string }).code = 'payload-too-large';
      throw err;
    }
    if (snap.exists()) {
      await updateDoc(ref, payload);
    } else {
      await setDoc(ref, payload);
    }
    return { ok: true, id };
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && (error as { code?: string }).code === 'payload-too-large') {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

async function adjustStockAtomic(productId: string, deltaQty: number) {
  if (!currentUser || !currentIsAdmin) return { ok: false, reason: 'not-admin' };
  const qty = Math.round(Number(deltaQty) || 0);
  if (!qty) return { ok: true };
  const id = sanitizeId(productId, 'p');
  const path = `products/${id}`;
  try {
    const ref = doc(db, 'products', id);
    const result = await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) return null;
      const data = snap.data();
      const nextStock = Math.max(0, Math.min(100000, Math.round(Number(data.stock || 0)) - qty));
      const nextSold = Math.max(0, Math.min(1000000, Math.round(Number(data.sold || 0)) + qty));
      tx.update(ref, { stock: nextStock, sold: nextSold, updatedAt: serverTimestamp() });
      return { stock: nextStock, sold: nextSold };
    });
    return { ok: true, result };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

async function deleteProductCloud(productId: string) {
  if (!currentUser || !currentIsAdmin) return { ok: false, reason: 'not-admin' };
  const id = sanitizeId(productId, 'p');
  const path = `products/${id}`;
  try {
    await deleteDoc(doc(db, 'products', id));
    return { ok: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

function categoryDocId(name: string): string {
  return sanitizeId(`cat-${name.toLowerCase()}`, 'cat');
}

async function saveCategoryCloud(cat: CategoryInput, orderIndex: number) {
  if (!currentUser || !currentIsAdmin) return { ok: false, reason: 'not-admin' };
  const id = cat.id ? sanitizeId(cat.id, 'cat') : categoryDocId(cat.name);
  const path = `categories/${id}`;
  try {
    const ref = doc(db, 'categories', id);
    const snap = await getDoc(ref);
    const payload: Record<string, unknown> = {
      name: clampStr(cat.name, 80),
      group: sanitizeMainGroup(cat.group),
      order: clampInt(orderIndex, 0, 10000, 0),
      updatedAt: serverTimestamp(),
    };
    if (snap.exists()) {
      await updateDoc(ref, payload);
    } else {
      payload.ownerId = currentUser.uid;
      payload.createdAt = serverTimestamp();
      await setDoc(ref, payload);
    }
    return { ok: true, id };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

async function deleteCategoryCloud(catIdOrName: string, isId = false) {
  if (!currentUser || !currentIsAdmin) return { ok: false, reason: 'not-admin' };
  const id = isId ? sanitizeId(catIdOrName, 'cat') : categoryDocId(catIdOrName);
  const path = `categories/${id}`;
  try {
    await deleteDoc(doc(db, 'categories', id));
    return { ok: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

async function saveSettingsCloud(settings: StoreSettingsInput) {
  if (!currentUser || !currentIsAdmin) return { ok: false, reason: 'not-admin' };
  const path = 'settings/store';
  const payload = {
    bcvRate: clampNum(settings.bcvRate, 0.01, 1000000, 36.5),
    bcvDate: clampStr(settings.bcvDate || new Date().toISOString().split('T')[0], 40),
    bcvTimestamp: clampNum(settings.bcvTimestamp, 0, 9999999999999, Date.now()),
    bank: clampStr(settings.bank, 120),
    phone: clampStr(settings.phone, 40),
    whatsapp: clampStr(settings.whatsapp, 40),
    rif: clampStr(settings.rif, 40),
    beneficiary: clampStr(settings.beneficiary, 150),
    updatedBy: currentUser.uid,
    updatedAt: serverTimestamp(),
  };
  try {
    const ref = doc(db, 'settings', 'store');
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, payload);
    } else {
      await setDoc(ref, payload);
    }
    return { ok: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

async function createSaleCloud(sale: SaleInput) {
  const id = sanitizeId(sale.id, 'PED');
  const path = `sales/${id}`;
  const isManualOrConfirmed = sale.status !== 'pendiente' || sale.source !== 'whatsapp';
  if (isManualOrConfirmed && (!currentUser || !currentIsAdmin)) {
    return { ok: false, reason: 'not-admin' };
  }
  const safeItems = (Array.isArray(sale.items) ? sale.items : []).slice(0, 25).map((item) => ({
    productId: clampStr(item.productId, 128),
    title: clampStr(item.title || 'Producto', 200),
    variant: clampStr(item.variant, 80),
    qty: clampInt(item.qty, 1, 1000, 1),
    unitPrice: clampNum(item.unitPrice, 0, 1000000, 0),
  }));
  if (safeItems.length === 0) return { ok: false, reason: 'empty-items' };

  const safeRate = clampNum(sale.bcvRate, 0.01, 1000000, 36.5);
  const safeTotalUsd = clampNum(sale.totalUsd, 0, 10000000, 0);
  const safeTotalBs = Math.min(10000000000, Math.max(0, Number((safeTotalUsd * safeRate).toFixed(2))));

  const payload = {
    code: id,
    status:
      sale.status === 'efectiva' || sale.status === 'rechazada' ? sale.status : 'pendiente',
    source: sale.source === 'manual' ? 'manual' : 'whatsapp',
    customerName: clampStr(sale.customerName || 'Cliente', 120),
    customerPhone: clampStr(sale.customerPhone, 40),
    customerAddress: clampStr(sale.customerAddress, 300),
    paymentMethod: clampStr(sale.paymentMethod || 'No especificado', 100),
    bcvRate: safeRate,
    bcvDate: clampStr(sale.bcvDate, 40),
    totalUsd: safeTotalUsd,
    totalBs: safeTotalBs,
    items: safeItems,
    notes: clampStr(sale.notes, 400),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'sales', id), payload);
    return { ok: true, id };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

async function updateSaleStatusCloud(
  saleId: string,
  status: 'efectiva' | 'rechazada' | 'pendiente',
  notes?: string
) {
  if (!currentUser || !currentIsAdmin) return { ok: false, reason: 'not-admin' };
  const id = sanitizeId(saleId, 'PED');
  const path = `sales/${id}`;
  try {
    const patch: Record<string, unknown> = {
      status,
      updatedAt: serverTimestamp(),
    };
    if (typeof notes === 'string') {
      patch.notes = clampStr(notes, 400);
    }
    await updateDoc(doc(db, 'sales', id), patch);
    return { ok: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

async function deleteSaleCloud(saleId: string) {
  if (!currentUser || !currentIsAdmin) return { ok: false, reason: 'not-admin' };
  const id = sanitizeId(saleId, 'PED');
  const path = `sales/${id}`;
  try {
    await deleteDoc(doc(db, 'sales', id));
    return { ok: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

async function runChunked<T, R>(items: T[], size: number, fn: (item: T, idx: number) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = [];
  for (let i = 0; i < items.length; i += size) {
    const chunk = items.slice(i, i + size);
    const chunkRes = await Promise.allSettled(chunk.map((item, offset) => fn(item, i + offset)));
    results.push(...chunkRes);
  }
  return results;
}

async function syncAllLocalToCloud(payload: {
  products: ProductInput[];
  categories: CategoryInput[];
  settings: StoreSettingsInput;
  sales: SaleInput[];
}) {
  if (!currentUser || !currentIsAdmin) return { ok: false, reason: 'not-admin' };
  let prodCount = 0;
  let catCount = 0;
  let saleCount = 0;

  await saveSettingsCloud(payload.settings);

  const catRes = await runChunked(payload.categories, 10, (cat, i) => saveCategoryCloud(cat, i));
  catRes.forEach((r) => {
    if (r.status === 'fulfilled' && r.value?.ok) catCount++;
  });

  const prodRes = await runChunked(payload.products, 8, (prod) => saveProductCloud(prod));
  prodRes.forEach((r) => {
    if (r.status === 'fulfilled' && r.value?.ok) prodCount++;
  });

  const saleRes = await runChunked(payload.sales, 10, async (sale) => {
    const ref = doc(db, 'sales', sanitizeId(sale.id, 'PED'));
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      return createSaleCloud(sale);
    }
    return { ok: false, reason: 'exists' };
  });
  saleRes.forEach((r) => {
    if (r.status === 'fulfilled' && r.value?.ok) saleCount++;
  });

  return { ok: true, prodCount, catCount, saleCount };
}

(window as unknown as Record<string, unknown>).anyerCloud = {
  getAuthState: () => ({
    ready: authReady,
    user: currentUser
      ? {
          uid: currentUser.uid,
          email: currentUser.email || '',
          displayName: currentUser.displayName || currentUser.email || '',
        }
      : null,
    isAdmin: currentIsAdmin,
  }),
  signInAdminWithGoogle,
  signInAdminWithGoogleIdToken,
  renderGoogleDirectButton,
  signOutAdmin,
  loadPublicStoreData,
  loadSalesData,
  saveProductCloud,
  adjustStockAtomic,
  deleteProductCloud,
  saveCategoryCloud,
  deleteCategoryCloud,
  categoryDocId,
  saveSettingsCloud,
  createSaleCloud,
  updateSaleStatusCloud,
  deleteSaleCloud,
  syncAllLocalToCloud,
  getIdToken,
};

if (typeof document !== 'undefined') {
  createIcons({ icons });
}
window.dispatchEvent(new CustomEvent('anyer-cloud-ready'));
