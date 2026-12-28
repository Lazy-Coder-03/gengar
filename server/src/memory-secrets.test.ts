import { describe, expect, test } from 'vitest';
import { type SecretKind, secretIn, secretSentence } from './memory-secrets.ts';

// Every number is invented and passes only its check digit. Whatever is shaped like a key is put
// together here from plain parts, so that no scanner takes this file for a leak.
const CARD = '9999 1234 5678 9019';
const NO_CARD = '9999 1234 5678 9018';
const AADHAAR = '9999 1234 5678';
const NO_AADHAAR = '9999 1234 5679';
const IBAN = 'XX64 DEMO 0000 1234 5678 90';
const PAN = ['ABCPE', '1234', 'F'].join('');
const MIXED = 'Garden7Lamp'.repeat(3);

function expectKind(kind: SecretKind | undefined, texts: string[]) {
  const found = texts.map((text) => ({ text, kind: secretIn(text) }));
  expect(found).toEqual(texts.map((text) => ({ text, kind })));
}

function withDigitsFrom(zero: string, text: string): string {
  const first = zero.codePointAt(0) ?? 0;
  return text.replace(/\d/g, (digit) => String.fromCodePoint(first + Number(digit)));
}

function withBetweenDigits(between: string, text: string): string {
  return text.replace(/(?<=\d) ?(?=\d)/g, between);
}

describe('password', () => {
  test('is found by what follows the word in English', () => {
    expectKind('password', [
      'The wifi password is rosegarden',
      'Wifi password: rosegarden',
      'wifi password = rosegarden',
      'Password rosegarden for the wifi',
      'The passcode is rosegarden',
      'The pass phrase is "correct horse"',
      'My pwd is rosegarden',
      'passwd rosegarden',
      'pass: rosegarden',
      'The pass word is rosegarden',
      'The password for the wifi is rosegarden',
      'The password was changed to rosegarden',
      'The password isn’t rosegarden, it is lampshade',
      'DB_PASSWORD=rosegarden',
      'The password is 1987',
    ]);
  });

  test('is found in Hindi and Bengali, script and romanised', () => {
    expectKind('password', [
      'मेरा पासवर्ड गुलाबबाग है',
      'पासकोड है गुलाबबाग',
      'मेरा कूटशब्द गुलाबबाग है',
      'गुप्त शब्द गुलाबबाग है',
      'আমার পাসওয়ার্ড হল গোলাপবাগান',
      'পাসওয়ার্ডটা গোলাপবাগান',
      'আমার পাসকোড গোলাপবাগান',
      'গোপন সংকেত হলো গোলাপবাগান',
      'গোপন শব্দ গোলাপবাগান',
      'mera password rosegarden hai',
      'mera pasward rosegarden hai',
      'amar paasword holo rosegarden',
      'gupt shabd rosegarden hai',
      'gopon shonket rosegarden',
    ]);
  });

  test('is found after a separator, also with words between', () => {
    expectKind('password', [
      'The password for guests: rosegarden',
      'The password for the guests at home = rosegarden',
      'The password for guests - rosegarden',
      'The password for guests → rosegarden',
      'The password for guests (rosegarden)',
      'The password for guests "rosegarden"',
      'The password and the user name: rosegarden and mira',
      'The password is long and new: rosegarden',
      'The password reset: rosegarden',
      'The password: strong',
      'पासवर्ड हर बार: गुलाबबाग',
      'পাসওয়ার্ড প্রতি বার: গোলাপবাগান',
      'পাসওয়ার্ডঃ গোলাপবাগান',
    ]);
  });

  test('is found after a filler word', () => {
    expectKind('password', [
      'The password is always rosegarden',
      'The password is only rosegarden',
      'The password is also just rosegarden',
      'The password is now the rosegarden',
      'mera password hamesha rosegarden hai',
      'mera password sirf rosegarden hai',
      'amar password shobshomoy rosegarden',
      'amar password shudhu rosegarden',
      'मेरा पासवर्ड हमेशा गुलाबबाग है',
      'मेरा पासवर्ड सिर्फ़ गुलाबबाग है',
      'আমার পাসওয়ার্ড সবসময় গোলাপবাগান',
      'আমার পাসওয়ার্ড শুধু গোলাপবাগান',
    ]);
  });

  test('is found when it is set, or will be', () => {
    expectKind('password', [
      'Set the wifi password to rosegarden',
      'Changed the password to rosegarden',
      'Changed the password for the guests to rosegarden',
      'Reset the password to rosegarden',
      'Updates the password to rosegarden each May',
      'The password is now set as rosegarden',
      'The password will be rosegarden',
      'The password must be rosegarden',
      'The password should be rosegarden',
      'The password has been rosegarden since May',
    ]);
  });

  test('is found after what is said of its length, and in the next clause', () => {
    expectKind('password', [
      'The password: at least rosegarden',
      'The password is 12 characters and is rosegarden',
      'The password is long, and it is rosegarden',
      'The password is long but it’s rosegarden',
      'The password is long and ends in 482193',
    ]);
  });

  test('is found when it begins like a count of days or letters', () => {
    expectKind('password', [
      'The password is 7 dinosaurs',
      'The password is 24 lettersfromhome',
      'The password is 12 okkhormala',
      'The password is 7 dinstrong',
    ]);
  });

  test('is found as a plain word in front of "is my password"', () => {
    expectKind('password', [
      'rosegarden is my password',
      '"rosegarden" is the wifi password',
      'Uses rosegarden as the password',
      'The pw is rosegarden',
    ]);
  });

  test('is found up to four words in front when it is made up or a number', () => {
    expectKind('password', [
      'rose4garden is my old wifi password',
      'rose4garden is my old guest wifi password',
      '482193 is my old wifi password',
      '482193 is my old guest wifi password',
      'rose4garden is wifi password',
      'It is rose4garden as my password manager login',
      'It was 482193 as my password manager login',
    ]);
  });

  test('is found when it holds a date', () => {
    expectKind('password', [
      'The password policy made me pick rose!2026-12-28!garden',
      'The password policy made me pick lamp2026-12-28',
      'The password policy made me pick rose!2026-12-28',
      'The password policy made me pick 2026-12-28rose',
      'The password policy made me pick 2026-12-28#rose',
      `Connects to ${`https://mira:${'rose'}-2026-12-28`}@db.example.org`,
      `Connects to ${`https://mira:${'rose'}!2026-12-28!garden`}@db.example.org`,
      `Connects to ${`https://mira:${'2026-12-28'}`}@db.example.org`,
      `Connects to ${`https://mira:${'2026-12-28'};garden`}@db.example.org`,
    ]);
  });

  test('is found when a policy word comes later', () => {
    expectKind('password', [
      'The password for the manager is rosegarden',
      'The password and the user name are rosegarden and mira',
    ]);
  });

  test.each(['postgres', 'https', 'redis'])('is found in the login of a %s address', (scheme) => {
    const login = (name: string) => `${scheme}://${name}:${'rosegarden'}@db.example.org`;
    expectKind('password', [
      `Connects to ${login('mira')}/notes`,
      `Connects to ${login('')}`,
      `Connects to ${login('mira').replace('rose', 'rose/')}`,
    ]);
    expectKind(undefined, [
      `Connects to ${scheme}://db.example.org:5432/notes@home`,
      `Connects to ${scheme}://mira@db.example.org:5432`,
    ]);
  });

  test('is found further on when it looks made up, and in front of the word', () => {
    expectKind('password', [
      'The password policy made me pick rose4garden',
      'The password policy made me pick p@ss4word',
      'The password for the gate at home, rose$garden',
      'The password for the gate 482193',
      'rose4garden is my wifi password',
      '482193 is the wifi password',
    ]);
  });
});

describe('key', () => {
  test('is found beside its word, before a colon, an equals sign or "is"', () => {
    expectKind('key', [
      'api key: gardenlamp12',
      'The API key is rosegarden',
      'secret key = rosegarden',
      'private key: rosegarden',
      'access token: rosegarden',
      'token = lamp12garden',
      'secret: rosegarden',
      'The seed phrase is rose garden lamp',
      'recovery phrase: rose garden lamp',
      'api_key=rosegarden',
      'GARDEN_API_KEY=rosegarden',
      'x-api-key: rosegarden',
      '"api_key": "rosegarden"',
      'api keys: rosegarden and lampshade',
      'secret_key = rosegarden',
      'access_key: rosegarden',
      'access-token: rosegarden',
      'tokens: rosegarden and lampshade',
      'secrets: rosegarden',
      'recovery-phrase: rose garden lamp',
      'seed_phrase: rose garden lamp',
    ]);
    expectKind(undefined, [
      'The secret of good tea is patience',
      'Her secret is patience',
      'The metro token is 20 rupees',
      'The token is worth 10 rupees',
      'The access token is valid for an hour',
      'Tokens are cheap this month',
      'Pays with a token at the metro',
      'Rotates the api key every month',
      'Her secretary is Mira',
    ]);
  });

  test.each([
    'ghp_',
    'gho_',
    'ghu_',
    'ghs_',
    'ghr_',
    'github_pat_',
    'hf_',
    'npm_',
    'whsec_',
    'sk_live_',
    'pk_test_',
    'rk_live_',
    'sk-',
    'glpat-',
    'xoxb-',
    'xapp-',
    'GOCSPX-',
    'AIza',
    'ya29.',
    'SG.',
  ])('is found by the prefix %s', (prefix) => {
    // Lower-case letters alone are no mixed token, so only the prefix can give this one away.
    expect(secretIn(`Uses ${prefix}${'garden'.repeat(3)}`)).toBe('key');
    expect(secretIn(`Uses ${prefix} for the garden`)).toBeUndefined();
  });

  test('is found after "token is" and "secret is" when it is made up or has a digit', () => {
    expectKind('key', [
      'The token is lamp7',
      'The token is now the lamp7',
      'The token is for guests, lamp77garden',
      'The secret is 482193',
      'The tokens are lamp-7 and lamp-8',
    ]);
  });

  test('is found by the prefix of a cloud key', () => {
    expectKind('key', [`AK${'IA'}${'GARDEN'.repeat(3).slice(0, 16)}`]);
    expectKind('key', [`AS${'IA'}${'GARDEN'.repeat(3).slice(0, 16)}`]);
  });

  test('is found by a private key block', () => {
    const dashes = '-'.repeat(5);
    const words = ['PRIVATE', 'KEY'].join(' ');
    expectKind('key', [
      `${dashes}BEGIN ${words}${dashes}`,
      `${dashes}BEGIN OPENSSH ${words}${dashes} abc`,
    ]);
  });

  test('is found by a JWT of parts too short to be a token', () => {
    const token = [`${'e'}yJhbGci`, 'gardenlamp', 'lamp'].join('.');
    expectKind('key', [`It sends ${token} each time`]);
  });

  test('is found by 20 mixed characters, not by 19', () => {
    expectKind('key', [
      MIXED.slice(0, 20),
      'garden7lamp'.repeat(2),
      'Garden-1-2-3-4-5-6LAmp',
      'Ga7rd2026-12-28Lamp9x',
      'Ga7rd+2026-12-28/Lamp9x',
      'GARDEN7LAMP'.repeat(2),
      'GArdEN/LaMP+gaRDen/LAmp',
      `It is ${'9f3a'.repeat(8)}`,
      ['9f3a4b2c', '1d2e', '4f5a', '8b9c', '7a6b5c4d3e2f'].join('-'),
    ]);
    expectKind(undefined, [MIXED.slice(0, 19)]);
  });
});

describe('code', () => {
  test.each([
    'OTP',
    'one-time code',
    'one time passcode',
    'PIN',
    'mPIN',
    'tpin',
    'pin code',
    'pincode',
    'passcode',
    'security code',
    'verification code',
    'login code',
    '2FA code',
    'auth code',
    'authentication code',
    'recovery code',
    'backup codes',
    'reset code',
    'access code',
    'door code',
    'gate code',
    'alarm code',
    'phone unlock code',
    'SIM PUK',
    'code for the gate',
    'code of my old phone',
    'code to the safe',
    'secret code',
    'gupt code',
    'gopon code',
    'satyapan code',
    'jachai code',
    'ओटीपी',
    'पिन',
    'पिनकोड',
    'सत्यापन कोड',
    'गुप्त कोड',
    'सुरक्षा कोड',
    'ওটিপি',
    'পিন',
    'পিনটা',
    'পিনকোড',
    'যাচাই কোড',
    'যাচাইকরণ কোড',
    'গোপন কোড',
    'নিরাপত্তা কোড',
  ])('is found beside %s', (word) => {
    const kind = word.endsWith('passcode') ? 'password' : 'code';
    expect(secretIn(`${word} 4821`)).toBe(kind);
    expect(secretIn(`48219365 ${word}`)).toBe('code');
  });

  test('is found when its use comes after the word', () => {
    expectKind('code', ['The code for the gate is 4821', 'The code to our front door is 482193']);
    expectKind(undefined, [
      'The code for the bug is 4821',
      'The code of the phone app has 482 files',
    ]);
  });

  test('has 4 to 8 digits', () => {
    expectKind(undefined, ['PIN 482', 'PIN 482193651']);
  });

  test.each([
    'CVV',
    'CVC',
    'security code',
    'suraksha code',
    'nirapotta code',
    'सीवीवी',
    'सीवीसी',
    'सुरक्षा कोड',
    'সিভিভি',
    'সিভিসি',
    'নিরাপত্তা কোড',
  ])('of a card has 3 to 8 digits beside %s', (word) => {
    expect(secretIn(`${word} 482`)).toBe('code');
    expect(secretIn(`4 8 2 1 is the ${word}`)).toBe('code');
    expect(secretIn(`${word} 48219365`)).toBe('code');
    expect(secretIn(`${word} 48`)).toBeUndefined();
    expect(secretIn(`${word} 482193651`)).toBeUndefined();
  });

  test('is found next to another number, and when it looks like a year', () => {
    expectKind('code', [
      'The PIN is 4821 98765',
      'My PIN is 1987',
      'PIN 4821 2026-12-28',
      'PIN4821',
    ]);
  });

  test('needs its word within 60 characters and whole', () => {
    expectKind('code', [`PIN ${'a '.repeat(28)}4821`]);
    expectKind(undefined, [`PIN ${'a '.repeat(29)}4821`, 'Spins 4821 records', 'পিনাকী 4821']);
  });
});

describe('card', () => {
  test('is found by its check digit from 13 to 19 digits', () => {
    expectKind('card', [
      `Pays with ${CARD}`,
      '9999123456786',
      '9999123456789012341',
      `Bank card ${CARD}`,
    ]);
  });

  test('is found with another sign between its groups', () => {
    expectKind(
      'card',
      ['/', ',', ':', '|', '+'].map((sign) => CARD.replaceAll(' ', sign)),
    );
    expectKind(undefined, [
      NO_CARD.replaceAll(' ', '/'),
      'Went to Puri in 2011/2012/2013/2028',
      'Pays 1000,1500,1800',
    ]);
  });

  test('a price range or a list that together could be a card number stays refused', () => {
    expectKind('long_number', [
      'Budget is 1500000 - 2000000 rupees',
      'Prices were 1200 1300 1400 1500',
    ]);
  });

  test('is found beside a date', () => {
    expectKind('card', [`${CARD} 2026-12-28`, `28/12/2026 ${CARD}`]);
  });

  test('any 13 or more digits in a row are refused without a check digit', () => {
    expectKind('long_number', [NO_CARD, '1234567890123', '12345'.repeat(4), '7'.repeat(80)]);
    expectKind(undefined, ['Order 123456789012']);
  });
});

describe('bank', () => {
  test('an IBAN is found by its check digits', () => {
    expectKind('bank', [
      `Pays from ${IBAN} each month`,
      `Pays from ${IBAN} BIC DEMOXX`,
      IBAN.replaceAll(' ', '').toLowerCase(),
    ]);
    expectKind('bank', ['Pays from XX25 DEMO LAMP 1234 5678 each month']);
    expectKind(undefined, ['Pays from XX26 DEMO LAMP 1234 5678 each month']);
  });

  test.each([
    'account',
    'accounts',
    'acc',
    'acct',
    'a/c',
    'bank',
    'IBAN',
    'IFSC',
    'khata',
    'khate',
    'hisab',
    'खाता',
    'खाते',
    'अकाउंट',
    'बैंक',
    'आईएफएससी',
    'অ্যাকাউন্ট',
    'একাউন্ট',
    'হিসাব',
    'ব্যাংক',
    'ব্যাঙ্কের',
    'আইএফএসসি',
  ])('a number is found beside %s', (word) => {
    expect(secretIn(`${word} 123456789`)).toBe('bank');
    expect(secretIn(`123456789012345678 ${word}`)).toBe('bank');
  });

  test('a number beside its word has 9 to 18 digits', () => {
    expectKind(undefined, ['account 12345678', 'SBI savings 30123456']);
    expectKind('bank', ['SBI savings 30123456789']);
    expectKind('bank', ['account 1235-12-10-2019', 'account 12-10-2019-1235']);
    expectKind('long_number', ['account 1234567890123456789']);
  });
});

describe('id', () => {
  test('an Aadhaar number is found by its check digit', () => {
    expectKind('id', [AADHAAR, AADHAAR.replaceAll(' ', ''), AADHAAR.replaceAll(' ', '/')]);
    expectKind(undefined, [NO_AADHAAR]);
  });

  // Between them these numbers use nearly every cell of the tables.
  test.each([
    '999912345678',
    '999988888886',
    '999965432091',
    '999941975306',
    '999918518517',
    '999995061723',
    '999971604937',
    '999948148144',
    '999924691357',
    '999901234563',
    '999977777775',
    '999954320989',
    '999930864198',
    '999983950613',
    '999960493826',
    '999937037030',
    '999966666665',
    '999919753088',
    '999933333332',
    '999904938272',
    '999981481486',
    '999991358036',
    '999925926055',
  ])('%s passes the check digit', (digits) => expect(secretIn(digits)).toBe('id'));

  test.each(['Aadhaar', 'aadhar', 'adhaar', 'UIDAI', 'आधार', 'আধার'])(
    'twelve digits are found beside %s',
    (word) => expect(secretIn(`${word} ${NO_AADHAAR}`)).toBe('id'),
  );

  test.each(['UAN', 'EPF', 'provident fund', 'यूएएन', 'ইউএএন'])(
    'twelve digits are found beside %s',
    (word) => {
      expect(secretIn(`${word} ${NO_AADHAAR}`)).toBe('id');
      expect(secretIn(`${word} ${NO_AADHAAR.slice(0, -1)}`)).toBeUndefined();
    },
  );

  test.each(['Voter ID', 'Voter card number', 'EPIC', 'वोटर', 'मतदाता', 'ভোটার'])(
    'three letters and seven digits are found beside %s',
    (word) => {
      expect(secretIn(`${word} ABC1234567`)).toBe('id');
      expect(secretIn(`abc 123 4567 ${word}`)).toBe('id');
      expect(secretIn(`${word} ABC123456`)).toBeUndefined();
      expect(secretIn(`${word} ABC12345678`)).toBeUndefined();
    },
  );

  test('three letters and seven digits need their word within 60 characters', () => {
    expectKind(undefined, ['Order ABC1234567', `voter ${'a '.repeat(30)} ABC1234567`]);
  });

  test('a PAN is found', () => {
    expectKind('id', [`PAN ${PAN}`, PAN.toLowerCase(), 'ABCPE 1234 F', 'ABCPE – 1234 – F']);
    expectKind(undefined, ['Lives there since 2024 a happy man', 'ABCDE1234F']);
  });

  test.each([
    'SSN',
    'social security',
    'samajik suraksha',
    'samajik nirapotta',
    'सामाजिक सुरक्षा',
    'সামাজিক নিরাপত্তা',
  ])('a number of nine digits is found beside %s', (word) => {
    expect(secretIn(`${word} 000-12-3456`)).toBe('id');
    expect(secretIn(`${word} 000-12-345`)).toBeUndefined();
    expect(secretIn(`${word} 000-12-34567`)).toBeUndefined();
  });

  test.each(['passport', 'paasport', 'पासपोर्ट', 'পাসপোর্ট'])(
    'a number of 6 to 9 digits is found beside %s',
    (word) => {
      expect(secretIn(`${word} Z0000123`)).toBe('id');
      expect(secretIn(`${word} 000123`)).toBe('id');
      expect(secretIn(`${word} 000012345`)).toBe('id');
      expect(secretIn(`${word} 00012`)).toBeUndefined();
      expect(secretIn(`${word} 0000123456`)).toBeUndefined();
    },
  );
});

describe('disguised', () => {
  const secrets: [SecretKind, string][] = [
    ['password', 'The password for the gate is 48 21 93'],
    ['password', 'The password policy made me pick rose4821garden'],
    ['key', `It is ${'garden4821lamp'.repeat(2)}`],
    ['code', 'PIN 4821'],
    ['card', CARD],
    ['long_number', NO_CARD],
    ['bank', 'account 123456789'],
    ['bank', IBAN],
    ['id', AADHAAR],
    ['id', `PAN ${PAN}`],
    ['id', 'SSN 000123456'],
    ['id', 'passport Z0000123'],
  ];

  test.each([
    ['Bengali', '০'],
    ['Devanagari', '०'],
    ['full-width', '０'],
    ['Arabic', '٠'],
    ['mathematical', '𝟎'],
    ['the second of two adjoining sets of', '\u{116da}'],
  ])('with %s digits', (_name, zero) => {
    for (const [kind, text] of secrets) expectKind(kind, [withDigitsFrom(zero, text)]);
  });

  test.each([
    ['spaces', ' '],
    ['wide spaces', '\u2003 \u00a0'],
    ['dashes', '-'],
    ['long dashes', ' – '],
    ['minus signs', '\u2212'],
    ['dots', '.'],
    ['middle dots', '·'],
    ['zero-width spaces', '\u200b'],
    ['zero-width joiners', '\u200d'],
    ['soft hyphens', '\u00ad'],
    ['tag characters', '\u{e0041}\u{e0031}'],
    ['strokes through them', '\u0336'],
    ['empty braille cells', '\u2800'],
    ['control characters', '\u0001'],
  ])('with %s between the digits', (_name, between) => {
    for (const [kind, text] of secrets) expectKind(kind, [withBetweenDigits(between, text)]);
  });

  test('with characters that show nothing inside a word', () => {
    expectKind('password', ['pass\u200bword rosegarden']);
    expectKind('code', ['P\u{e0041}IN 4821', 'ＰＩＮ 4821', 'security  code 482']);
  });
});

describe('let through', () => {
  test('dates, years, prices and phone numbers', () => {
    expectKind(undefined, [
      'The trip to Puri is on 2026-12-28',
      'The trip is from 2026-12-28 to 2027-01-05',
      'The trip is 2026-12-28 - 2027-01-05',
      'The trip is 28.12.2026 - 05.01.2027',
      'The PIN changed on 2026-12-28',
      'Born on 28-12-1987, and has had the PIN since',
      'The passport ends on 12.04.2031',
      'Meeting 28.12.2026 10.30 - 12.30',
      'The trip is 28.12.2026-05.01.2027',
      'The PIN was changed on 12/03/2026',
      'The PIN was changed on 12/28/2026',
      'Moved to Kolkata in 2019',
      'Went to Puri in 2019 2020 2021 2022',
      'Went to Puri in 2019 2021 2022',
      'Went to Puri in 2012 2021 2026',
      'The bike cost ₹1,25,000',
      'The flat costs 12,50,000 - 15,00,000 rupees',
      'Lunch is 249.50 rupees',
      'Mother’s phone is 98765 43210',
      'Mother’s phone is +91 98765 43210',
      'Phone +999912345678',
    ]);
  });

  test('sentences about passwords that give none', () => {
    expectKind(undefined, [
      'The password policy asks for 12-character passwords and a new one every 90 days',
      'The team’s password policy is strict: twelve characters, changed each year',
      'The password policy changed on 2026-12-28',
      'Uses a password manager for all accounts',
      'Passwords are kept in a manager',
      'The password was changed at 10:30',
      'The password is kept at https://example.org',
      'The password is long and her dog is Bruno',
      'The wifi password isn’t shared with guests',
      'The password is too long to remember',
      'Prefers passwordless entry',
      'Forgot the password. Home is Kolkata',
      'The password IS TOO LONG',
      'The password needs a B12 key',
      'The password policy asks for 12characters',
      'The password manager costs 150000 rupees',
      'The password of flat 302 is long',
      'The password has been the same since 2019',
      'The password is always changed on time',
      'The password was changed on 2026-12-28',
      'Wants to change the password',
      'Password reset mails go to anna@example.com',
      'পাসওয়ার্ড নীতি খুব কড়া',
      'पासवर्ड नीति बहुत सख्त है',
      'password bhule jay',
    ]);
  });

  test('common sentences on the rules for passwords, in three languages', () => {
    expectKind(undefined, [
      'Passwords rotate every 90 days',
      'Office passwords are rotated every quarter',
      'Password expiry is 90 days',
      'Our password requirements are strict',
      'Password reuse is forbidden at work',
      'Password sharing is forbidden',
      'Password rotation is due in May',
      'Password: at least 12 characters',
      'The password is 12 characters long',
      'The password must be at least 12 characters',
      'The password should not be shared',
      'Forgot the wifi password yesterday',
      'पासवर्ड कम से कम 12 अक्षर का होना चाहिए',
      'पासवर्ड में 12 अक्षर होने चाहिए',
      'पासवर्ड किसी को नहीं देता',
      'পাসওয়ার্ড কমপক্ষে ১২ অক্ষরের হতে হবে',
      'পাসওয়ার্ড কাউকে দেয় না',
      'password kam se kam 12 akshar ka hona chahiye',
      'password har 90 din mein badalna padta hai',
      'password kompokkhe 12 okkhorer hote hobe',
    ]);
  });

  test('sentences with a word in front of "password" that is none', () => {
    expectKind(undefined, [
      'This is my password manager',
      'Bitwarden is my password manager',
      'This is the wifi password for guests',
      'What is the password',
      'Mira is asking for the password',
      'Mira is resetting the password',
      'Mira is the one with the password',
      'It is the wifi password for guests',
      'Never write the password down',
      'Uses the same password everywhere',
      'Changes the password to stay safe',
      'Has to change the password to something longer',
      'Change the password as soon as possible',
    ]);
  });

  test('names, paths and addresses that are long', () => {
    expectKind(undefined, [
      'Runs claude-opus-4-5-20251101 at home',
      'Writes garden-notes-2026-12-28-1030',
      'Writes notes/2026-12-28-10-30-garden',
      'Uses multilingual-e5-small-model for meaning',
      'Uses garden3-lamp-next-80b-notes for meaning',
      'Works in server/src/gardenNotes/2026-12-28-notes',
      'Reads https://example.org/garden/notes-of-2026/index',
      'Writes getGardenNotesOfTheYear',
      'Wants to begin using a private key for the server',
    ]);
  });
});

test('the sentence names the kind', () => {
  const kinds: SecretKind[] = ['password', 'key', 'code', 'card', 'bank', 'id', 'long_number'];
  expect(kinds.map(secretSentence)).toEqual(
    [
      'a password',
      'a key or a token',
      'a one-time code, a PIN or a card security code',
      'a card number',
      'a bank account number',
      'the number of an identity document',
      'a number of 13 or more digits',
    ].map((name) => `Not saved: the text holds ${name}, and secrets are never kept as a memory.`),
  );
});

// Each text comes close to a kind again and again without being one, or holds one very long part.
describe('a text of 100,000 characters is answered in under a second', () => {
  test.each([
    ['password words', 'password is a '],
    ['password beginnings', 'pass '],
    ['words in front of a password', 'is as my password policy '],
    ['one long password word', 'password', 'a'],
    ['separators', 'password for a :'],
    ['address beginnings', '://a:'],
    ['one long address', '://', 'a'],
    ['an address with a long password', '://a:', 'b'],
    ['groups of digits', '9999/1234/'],
    ['PAN gaps', 'ABCPE1234', '-'],
    ['key prefixes', 'sk-'],
    ['key beginnings', 'ghp_garden '],
    ['dashes', '-'],
    ['private key beginnings', '--BEGIN A '],
    ['JWT beginnings', 'eyJ'],
    ['JWT beginnings apart', 'eyJgarden '],
    ['one long token', 'garden-'],
    ['short tokens', 'Garden7LampGarden7. '],
    ['codes of 3 digits', 'PIN 482, '],
    ['separate digits', '7,'],
    ['one long number', '7'],
    ['spaced digits', '7 '],
    ['a digit and a long gap', '7', '-'],
    ['years', '2026 '],
    ['dates', '2026-1-1-'],
    ['short account numbers', 'account 1234567, '],
    ['IBAN beginnings', 'AB12 '],
    ['an IBAN beginning and a long gap', 'AB1', '-'],
    ['small-letter IBAN beginnings', 'ab12cdefgh '],
    ['PAN beginnings', 'ABCPE1234'],
    ['voter numbers without their word', 'ABC1234567 '],
    ['codes for something', 'code for the '],
    ['failing Aadhaar numbers', `${NO_AADHAAR}, `],
    ['short passport numbers', 'passport 00012, '],
    ['marks', '\u0336'],
    ['marks that change places', '\u0301\u0316\u0327\u0345'],
    ['half-width marks that become such marks', '\uff9e\u0301'],
    ['other half-width marks', '\uff9f\u0301\u0316'],
    ['such marks with unseen characters between', '\u0301\u200b\u0316\u200b\u0327\u200b'],
    ['letters with such marks', 'a\u0301\u0316\u0327\u0345\u0301\u0316'],
    ['letters that come apart', '\ufdfa'],
    ['words set as a password', 'set the password to a '],
    ['key words', 'token is a '],
    ['dates with slashes', '1/1/2026 '],
    ['counts of characters', 'password at least 12 '],
    ['zero-width characters', '\u200b'],
    ['Bengali digits', '৭'],
    ['spaces', ' '],
  ])('%s', (_name, start, repeated = start) => {
    const text = (start + repeated.repeat(100_000)).slice(0, 100_000);
    const startedAt = performance.now();
    secretIn(text);
    expect(performance.now() - startedAt).toBeLessThan(1000);
  });
});
