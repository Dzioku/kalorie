// Wspólne produkty i potrawy przez Firebase (logowanie e-mailem + baza Firestore).
// SDK ładujemy dopiero, gdy jest konfiguracja, żeby aplikacja bez niej działała jak dawniej.
import { firebaseConfig } from './firebase-config.js';

const SDK = 'https://www.gstatic.com/firebasejs/13.4.0/';
let api = null;

export const configured = !!firebaseConfig;

// onUser(user|null), onShared(lista|null, błąd?)
export async function init(onUser, onShared) {
  if (!configured) return;
  const [{ initializeApp }, auth, fs] = await Promise.all(
    ['app', 'auth', 'firestore'].map(m => import(`${SDK}firebase-${m}.js`)));
  const app = initializeApp(firebaseConfig);
  api = { auth, fs, a: auth.getAuth(app), db: fs.getFirestore(app) };
  let stop = null;
  auth.onAuthStateChanged(api.a, user => {
    stop?.();
    stop = null;
    onUser(user);
    if (user) stop = fs.onSnapshot(fs.collection(api.db, 'shared'),
      snap => onShared(snap.docs.map(d => d.data())),
      err => onShared(null, err));
  });
}

export const signIn = (email, password) => api.auth.signInWithEmailAndPassword(api.a, email, password);
export const signOut = () => api.auth.signOut(api.a);
// Firestore nie przyjmuje pól undefined, stąd kopia przez JSON
export const share = item => api.fs.setDoc(api.fs.doc(api.db, 'shared', item.id), JSON.parse(JSON.stringify(item)));
export const unshare = id => api.fs.deleteDoc(api.fs.doc(api.db, 'shared', id));
