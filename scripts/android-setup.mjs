// Ajusta o projeto Android gerado pelo Capacitor: link de retorno do login do Google e backup desligado.
import { readFile, writeFile } from 'node:fs/promises';

const FILE = 'android/app/src/main/AndroidManifest.xml';
const FILTER = `            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="com.life.player" />
            </intent-filter>
`;

let xml = await readFile(FILE, 'utf8');
if (!xml.includes('android:scheme="com.life.player"')) {
  const marker = '</activity>';
  const at = xml.indexOf(marker);
  if (at < 0) {
    throw new Error('AndroidManifest.xml inesperado: <activity> não encontrada.');
  }
  xml = xml.slice(0, at) + FILTER + '        ' + xml.slice(at);
}
xml = xml.replace('android:allowBackup="true"', 'android:allowBackup="false"');
await writeFile(FILE, xml);
console.log('OK: AndroidManifest.xml ajustado.');
