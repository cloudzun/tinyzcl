import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: { providerId?: string | null; email?: string | null }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const u = auth.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid,
      email: u?.email,
      emailVerified: u?.emailVerified,
      isAnonymous: u?.isAnonymous,
      tenantId: u?.tenantId,
      providerInfo:
        u?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function isEmbeddedFrame(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function getStandaloneAuthUrl(): string {
  const standaloneUrl = new URL(window.location.href);
  if (standaloneUrl.hostname === '127.0.0.1') {
    standaloneUrl.hostname = 'localhost';
  }
  return standaloneUrl.toString();
}

export interface GoogleSignInResult {
  user: User | null;
  needsStandaloneWindow: boolean;
  errorMessage: string | null;
}

export async function signInWithGoogle(): Promise<GoogleSignInResult> {
  const standaloneUrl = new URL(window.location.href);
  if (standaloneUrl.hostname === '127.0.0.1') {
    standaloneUrl.hostname = 'localhost';
    window.location.replace(standaloneUrl.toString());
    return { user: null, needsStandaloneWindow: false, errorMessage: null };
  }

  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const credential = await signInWithPopup(auth, provider);
    return {
      user: credential.user,
      needsStandaloneWindow: false,
      errorMessage: null,
    };
  } catch (err) {
    const code =
      err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : '';
    const popupFallbackCodes = new Set([
      'auth/popup-blocked',
      'auth/popup-closed-by-user',
      'auth/cancelled-popup-request',
      'auth/unauthorized-domain',
    ]);
    const needsStandaloneWindow = isEmbeddedFrame() || popupFallbackCodes.has(code);
    const errorMessage =
      code === 'auth/unauthorized-domain'
        ? '当前域名尚未完成登录授权生效，请等待约 60 秒后刷新，或点击下方在新窗口中打开登录。'
        : code === 'auth/popup-blocked'
          ? '登录弹窗被浏览器拦截，请允许弹窗或在新窗口中打开登录。'
          : code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request'
            ? '已取消 Google 登录。'
            : `Google 登录失败${code ? ` (${code})` : ''}，请稍后重试。`;

    return {
      user: null,
      needsStandaloneWindow,
      errorMessage,
    };
  }
}

export async function signOutGoogle(): Promise<void> {
  await signOut(auth);
}
