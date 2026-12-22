// F19 §8.15.0 the emails a ready-made automation starts with, in en, bs, hr and sr (Latin). They
// are copied into the environment as ordinary visual templates that the merchant edits afterwards,
// so this is seed data, not interface text. The Bosnian, Croatian and Serbian texts are drafts for
// a native-speaker review (F19 §17).
import type { EmailBlock, RecipeEmail, RichText } from '@commerce/contracts';

export const SEED_LANGUAGES = ['en', 'bs', 'hr', 'sr'] as const;
export type SeedLanguage = (typeof SEED_LANGUAGES)[number];

/** The seed of a locale: its language when we have it, else English. */
export const seedLanguage = (locale: string): SeedLanguage => {
  const language = locale.split('-')[0]?.toLowerCase();
  return SEED_LANGUAGES.find((known) => known === language) ?? 'en';
};

type Shared = {
  cartButton: string;
  storeButton: string;
  total: string;
  codeTitle: string;
  expires: string;
  unsubscribe: string;
  preferences: string;
};

const SHARED: Record<SeedLanguage, Shared> = {
  en: {
    cartButton: 'Return to your cart',
    storeButton: 'Visit the shop',
    total: 'Total',
    codeTitle: 'Your discount code',
    expires: 'Valid until',
    unsubscribe: 'Unsubscribe',
    preferences: 'Email settings',
  },
  bs: {
    cartButton: 'Nazad u korpu',
    storeButton: 'Posjetite trgovinu',
    total: 'Ukupno',
    codeTitle: 'Vaš kod za popust',
    expires: 'Važi do',
    unsubscribe: 'Odjava',
    preferences: 'Postavke e-pošte',
  },
  hr: {
    cartButton: 'Natrag u košaricu',
    storeButton: 'Posjetite trgovinu',
    total: 'Ukupno',
    codeTitle: 'Vaš kod za popust',
    expires: 'Vrijedi do',
    unsubscribe: 'Odjava',
    preferences: 'Postavke e-pošte',
  },
  sr: {
    cartButton: 'Nazad u korpu',
    storeButton: 'Posetite prodavnicu',
    total: 'Ukupno',
    codeTitle: 'Vaš kod za popust',
    expires: 'Važi do',
    unsubscribe: 'Odjava',
    preferences: 'Podešavanja e-pošte',
  },
};

/** What the merchant calls each email: the names the setup form shows before it is saved. */
const NAMES: Record<RecipeEmail, Record<SeedLanguage, string>> = {
  reminder: {
    en: 'Cart reminder',
    bs: 'Podsjetnik na korpu',
    hr: 'Podsjetnik na košaricu',
    sr: 'Podsetnik na korpu',
  },
  offer: {
    en: 'Cart with a discount',
    bs: 'Korpa s popustom',
    hr: 'Košarica s popustom',
    sr: 'Korpa sa popustom',
  },
  expiring: {
    en: 'Code expires soon',
    bs: 'Kod uskoro ističe',
    hr: 'Kod uskoro ističe',
    sr: 'Kod uskoro ističe',
  },
  still_there: {
    en: 'Cart is still here',
    bs: 'Korpa je još tu',
    hr: 'Košarica je još tu',
    sr: 'Korpa je još tu',
  },
  last_call: {
    en: 'Last reminder',
    bs: 'Posljednji podsjetnik',
    hr: 'Posljednji podsjetnik',
    sr: 'Poslednji podsetnik',
  },
  welcome: { en: 'Welcome', bs: 'Dobrodošlica', hr: 'Dobrodošlica', sr: 'Dobrodošlica' },
  welcome_code: {
    en: 'Welcome with a discount',
    bs: 'Dobrodošlica s popustom',
    hr: 'Dobrodošlica s popustom',
    sr: 'Dobrodošlica sa popustom',
  },
  follow_up: {
    en: 'Something to like',
    bs: 'Nešto za vas',
    hr: 'Nešto za vas',
    sr: 'Nešto za vas',
  },
  thank_you: {
    en: 'Thank you and care tips',
    bs: 'Zahvalnica i savjeti za održavanje',
    hr: 'Zahvalnica i savjeti za održavanje',
    sr: 'Zahvalnica i saveti za održavanje',
  },
  miss_you: {
    en: 'We miss you',
    bs: 'Nedostajete nam',
    hr: 'Nedostajete nam',
    sr: 'Nedostajete nam',
  },
  come_back_code: {
    en: 'Discount to come back',
    bs: 'Popust za povratak',
    hr: 'Popust za povratak',
    sr: 'Popust za povratak',
  },
  come_back: { en: 'Come back', bs: 'Vratite se', hr: 'Vratite se', sr: 'Vratite se' },
};

export const seedName = (email: RecipeEmail, language: SeedLanguage) => NAMES[email][language];

type Copy = { subject: string; preheader: string; heading: string; body: string };

/** In subjects and preheaders `{value}` and `{expiry}` become the code's value and date. */
const COPY: Record<RecipeEmail, Record<SeedLanguage, Copy>> = {
  reminder: {
    en: {
      subject: 'You left something behind',
      preheader: 'Your cart is saved for you.',
      heading: 'You left something behind',
      body: 'The things you picked are still in your cart.',
    },
    bs: {
      subject: 'Nešto vas čeka u korpi',
      preheader: 'Vaša korpa je sačuvana.',
      heading: 'Nešto vas čeka u korpi',
      body: 'Artikli koje ste odabrali još su u vašoj korpi.',
    },
    hr: {
      subject: 'Nešto vas čeka u košarici',
      preheader: 'Vaša košarica je spremljena.',
      heading: 'Nešto vas čeka u košarici',
      body: 'Artikli koje ste odabrali još su u vašoj košarici.',
    },
    sr: {
      subject: 'Nešto vas čeka u korpi',
      preheader: 'Vaša korpa je sačuvana.',
      heading: 'Nešto vas čeka u korpi',
      body: 'Artikli koje ste izabrali još su u vašoj korpi.',
    },
  },
  offer: {
    en: {
      subject: "Here's {value} off your cart",
      preheader: 'A code just for you.',
      heading: 'A discount on your cart',
      body: 'Use the code below. The button adds it for you.',
    },
    bs: {
      subject: '{value} popusta na vašu korpu',
      preheader: 'Kod samo za vas.',
      heading: 'Popust na vašu korpu',
      body: 'Iskoristite kod ispod. Dugme ga dodaje umjesto vas.',
    },
    hr: {
      subject: '{value} popusta na vašu košaricu',
      preheader: 'Kod samo za vas.',
      heading: 'Popust na vašu košaricu',
      body: 'Iskoristite kod u nastavku. Gumb ga dodaje umjesto vas.',
    },
    sr: {
      subject: '{value} popusta na vašu korpu',
      preheader: 'Kod samo za vas.',
      heading: 'Popust na vašu korpu',
      body: 'Iskoristite kod ispod. Dugme ga dodaje umesto vas.',
    },
  },
  expiring: {
    en: {
      subject: 'Your {value} code expires on {expiry}',
      preheader: 'Use it before it runs out.',
      heading: 'Your code is about to expire',
      body: 'Your discount is still waiting. After that day the code no longer works.',
    },
    bs: {
      subject: 'Vaš kod za {value} popusta ističe {expiry}',
      preheader: 'Iskoristite ga na vrijeme.',
      heading: 'Vaš kod uskoro ističe',
      body: 'Popust vas još čeka. Nakon tog dana kod više ne vrijedi.',
    },
    hr: {
      subject: 'Vaš kod za {value} popusta istječe {expiry}',
      preheader: 'Iskoristite ga na vrijeme.',
      heading: 'Vaš kod uskoro istječe',
      body: 'Popust vas još čeka. Nakon tog dana kod više ne vrijedi.',
    },
    sr: {
      subject: 'Vaš kod za {value} popusta ističe {expiry}',
      preheader: 'Iskoristite ga na vreme.',
      heading: 'Vaš kod uskoro ističe',
      body: 'Popust vas još čeka. Posle tog dana kod više ne važi.',
    },
  },
  still_there: {
    en: {
      subject: 'Your cart is still here',
      preheader: 'Pick up where you stopped.',
      heading: 'Your cart is still here',
      body: 'You can finish your order whenever it suits you.',
    },
    bs: {
      subject: 'Vaša korpa je još tu',
      preheader: 'Nastavite tamo gdje ste stali.',
      heading: 'Vaša korpa je još tu',
      body: 'Narudžbu možete završiti kad god vam odgovara.',
    },
    hr: {
      subject: 'Vaša košarica je još tu',
      preheader: 'Nastavite gdje ste stali.',
      heading: 'Vaša košarica je još tu',
      body: 'Narudžbu možete dovršiti kad god vam odgovara.',
    },
    sr: {
      subject: 'Vaša korpa je još tu',
      preheader: 'Nastavite tamo gde ste stali.',
      heading: 'Vaša korpa je još tu',
      body: 'Porudžbinu možete da završite kad god vam odgovara.',
    },
  },
  last_call: {
    en: {
      subject: 'Still thinking it over?',
      preheader: 'We are here if you have questions.',
      heading: 'Still thinking it over?',
      body: 'If something is holding you back, reply to this email and we will help.',
    },
    bs: {
      subject: 'Još razmišljate?',
      preheader: 'Tu smo ako imate pitanja.',
      heading: 'Još razmišljate?',
      body: 'Ako vas nešto koči, odgovorite na ovu poruku i pomoći ćemo vam.',
    },
    hr: {
      subject: 'Još razmišljate?',
      preheader: 'Tu smo ako imate pitanja.',
      heading: 'Još razmišljate?',
      body: 'Ako vas nešto koči, odgovorite na ovu poruku i pomoći ćemo vam.',
    },
    sr: {
      subject: 'Još razmišljate?',
      preheader: 'Tu smo ako imate pitanja.',
      heading: 'Još razmišljate?',
      body: 'Ako vas nešto koči, odgovorite na ovu poruku i pomoći ćemo vam.',
    },
  },
  welcome: {
    en: {
      subject: 'Welcome',
      preheader: 'Good to have you here.',
      heading: 'Welcome',
      body: 'Thank you for subscribing. From now on you hear about new things first.',
    },
    bs: {
      subject: 'Dobro došli',
      preheader: 'Drago nam je što ste tu.',
      heading: 'Dobro došli',
      body: 'Hvala na prijavi. Od sada prvi saznajete za novosti.',
    },
    hr: {
      subject: 'Dobro došli',
      preheader: 'Drago nam je što ste tu.',
      heading: 'Dobro došli',
      body: 'Hvala na prijavi. Od sada prvi saznajete za novosti.',
    },
    sr: {
      subject: 'Dobro došli',
      preheader: 'Drago nam je što ste tu.',
      heading: 'Dobro došli',
      body: 'Hvala na prijavi. Od sada prvi saznajete za novosti.',
    },
  },
  welcome_code: {
    en: {
      subject: "Welcome, here's {value} off",
      preheader: 'A code for your first order.',
      heading: 'Welcome',
      body: 'Thank you for subscribing. Use the code below on your next order.',
    },
    bs: {
      subject: 'Dobro došli, {value} popusta za vas',
      preheader: 'Kod za vašu narudžbu.',
      heading: 'Dobro došli',
      body: 'Hvala na prijavi. Iskoristite kod ispod pri sljedećoj kupovini.',
    },
    hr: {
      subject: 'Dobro došli, {value} popusta za vas',
      preheader: 'Kod za vašu narudžbu.',
      heading: 'Dobro došli',
      body: 'Hvala na prijavi. Iskoristite kod u nastavku pri sljedećoj kupnji.',
    },
    sr: {
      subject: 'Dobro došli, {value} popusta za vas',
      preheader: 'Kod za vašu porudžbinu.',
      heading: 'Dobro došli',
      body: 'Hvala na prijavi. Iskoristite kod ispod pri sledećoj kupovini.',
    },
  },
  follow_up: {
    en: {
      subject: 'Something you might like',
      preheader: 'Have a look around.',
      heading: 'Have a look around',
      body: 'See what is new in the shop. Reply to this email if you need help choosing.',
    },
    bs: {
      subject: 'Možda vam se svidi',
      preheader: 'Pogledajte šta ima novo.',
      heading: 'Pogledajte šta ima novo',
      body: 'Pogledajte novosti u trgovini. Odgovorite na poruku ako trebate pomoć pri izboru.',
    },
    hr: {
      subject: 'Možda vam se svidi',
      preheader: 'Pogledajte što ima novo.',
      heading: 'Pogledajte što ima novo',
      body: 'Pogledajte novosti u trgovini. Odgovorite na poruku ako trebate pomoć pri odabiru.',
    },
    sr: {
      subject: 'Možda vam se svidi',
      preheader: 'Pogledajte šta ima novo.',
      heading: 'Pogledajte šta ima novo',
      body: 'Pogledajte novosti u prodavnici. Odgovorite na poruku ako vam treba pomoć pri izboru.',
    },
  },
  thank_you: {
    en: {
      subject: 'Thank you for your order',
      preheader: 'A few tips to keep it in good shape.',
      heading: 'Thank you for your order',
      body: 'We hope everything arrived well. Follow the care instructions on the label so it lasts longer. Reply to this email if something is not right.',
    },
    bs: {
      subject: 'Hvala na narudžbi',
      preheader: 'Nekoliko savjeta za duži vijek.',
      heading: 'Hvala na narudžbi',
      body: 'Nadamo se da je sve stiglo u redu. Pratite upute za održavanje na etiketi kako bi duže trajalo. Ako nešto nije u redu, odgovorite na ovu poruku.',
    },
    hr: {
      subject: 'Hvala na narudžbi',
      preheader: 'Nekoliko savjeta za dulji vijek.',
      heading: 'Hvala na narudžbi',
      body: 'Nadamo se da je sve stiglo u redu. Slijedite upute za održavanje na etiketi kako bi dulje trajalo. Ako nešto nije u redu, odgovorite na ovu poruku.',
    },
    sr: {
      subject: 'Hvala na porudžbini',
      preheader: 'Nekoliko saveta za duži vek.',
      heading: 'Hvala na porudžbini',
      body: 'Nadamo se da je sve stiglo u redu. Pratite uputstvo za održavanje na etiketi kako bi duže trajalo. Ako nešto nije u redu, odgovorite na ovu poruku.',
    },
  },
  miss_you: {
    en: {
      subject: 'We miss you',
      preheader: 'It has been a while.',
      heading: 'We miss you',
      body: 'It has been a while since your last order. Come and see what is new.',
    },
    bs: {
      subject: 'Nedostajete nam',
      preheader: 'Dugo se nismo vidjeli.',
      heading: 'Nedostajete nam',
      body: 'Prošlo je neko vrijeme od vaše posljednje narudžbe. Pogledajte šta ima novo.',
    },
    hr: {
      subject: 'Nedostajete nam',
      preheader: 'Dugo se nismo vidjeli.',
      heading: 'Nedostajete nam',
      body: 'Prošlo je neko vrijeme od vaše posljednje narudžbe. Pogledajte što ima novo.',
    },
    sr: {
      subject: 'Nedostajete nam',
      preheader: 'Dugo se nismo videli.',
      heading: 'Nedostajete nam',
      body: 'Prošlo je neko vreme od vaše poslednje porudžbine. Pogledajte šta ima novo.',
    },
  },
  come_back_code: {
    en: {
      subject: '{value} off to welcome you back',
      preheader: 'A code just for you.',
      heading: 'Welcome back',
      body: 'Use the code below on your next order.',
    },
    bs: {
      subject: '{value} popusta za povratak',
      preheader: 'Kod samo za vas.',
      heading: 'Drago nam je da ste se vratili',
      body: 'Iskoristite kod ispod pri sljedećoj narudžbi.',
    },
    hr: {
      subject: '{value} popusta za povratak',
      preheader: 'Kod samo za vas.',
      heading: 'Drago nam je da ste se vratili',
      body: 'Iskoristite kod u nastavku pri sljedećoj narudžbi.',
    },
    sr: {
      subject: '{value} popusta za povratak',
      preheader: 'Kod samo za vas.',
      heading: 'Drago nam je da ste se vratili',
      body: 'Iskoristite kod ispod pri sledećoj porudžbini.',
    },
  },
  come_back: {
    en: {
      subject: 'Come back and have a look',
      preheader: 'The shop has changed since your last visit.',
      heading: 'Come back and have a look',
      body: 'There is plenty that is new since your last order.',
    },
    bs: {
      subject: 'Vratite se i pogledajte',
      preheader: 'Mnogo se toga promijenilo.',
      heading: 'Vratite se i pogledajte',
      body: 'Od vaše posljednje narudžbe stiglo je mnogo novog.',
    },
    hr: {
      subject: 'Vratite se i pogledajte',
      preheader: 'Puno se toga promijenilo.',
      heading: 'Vratite se i pogledajte',
      body: 'Od vaše posljednje narudžbe stiglo je puno novog.',
    },
    sr: {
      subject: 'Vratite se i pogledajte',
      preheader: 'Mnogo toga se promenilo.',
      heading: 'Vratite se i pogledajte',
      body: 'Od vaše poslednje porudžbine stiglo je mnogo novog.',
    },
  },
};

const VALUE = '{{ coupon.value_display }}';
const EXPIRY = "{{ coupon.expires_at | date: 'long' }}";
const liquid = (text: string) => text.replaceAll('{value}', VALUE).replaceAll('{expiry}', EXPIRY);

const WITH_CART: readonly RecipeEmail[] = [
  'reminder',
  'offer',
  'expiring',
  'still_there',
  'last_call',
];
const WITH_CODE: readonly RecipeEmail[] = ['offer', 'expiring', 'welcome_code', 'come_back_code'];

/** A block's text holds no Liquid: the subject and the discount block name the value and date. */
const text = (value: string): RichText => [{ type: 'text', value }];

export function seedContent(email: RecipeEmail, language: SeedLanguage) {
  const copy = COPY[email][language];
  const shared = SHARED[language];
  const cart = WITH_CART.includes(email);
  const code = WITH_CODE.includes(email);
  const blocks: EmailBlock[] = [
    { id: 'heading', type: 'text', style: 'heading', text: text(copy.heading) },
    { id: 'body', type: 'text', style: 'normal', text: text(copy.body) },
    ...(cart
      ? [
          {
            id: 'cart',
            type: 'cart_items' as const,
            total_label: shared.total,
            button_label: shared.cartButton,
          },
        ]
      : []),
    ...(code
      ? [
          {
            id: 'code',
            type: 'discount_code' as const,
            title: text(shared.codeTitle),
            step_key: null,
            show_expiry: true,
            expiry_label: shared.expires,
          },
        ]
      : []),
    ...(cart
      ? []
      : [
          {
            id: 'shop',
            type: 'button' as const,
            label: shared.storeButton,
            target: { kind: 'store' as const },
          },
        ]),
    {
      id: 'footer',
      type: 'footer',
      text: [],
      unsubscribe_label: shared.unsubscribe,
      preferences_label: shared.preferences,
    },
  ];
  return {
    subject: liquid(copy.subject),
    preheader: liquid(copy.preheader),
    body: { type: 'visual' as const, blocks },
  };
}
