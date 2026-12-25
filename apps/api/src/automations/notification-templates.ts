import { NOTIFICATION_CATALOG, type NotificationCatalogEntry } from '@commerce/contracts';

// F19 §8.16 the seeded system templates of the transactional notifications (slice F19.12): one
// per notification and channel, in the platform default locales en, bs, hr and sr (Serbian in
// Latin script). These are merchant-editable template contents, not UI strings: the merchant
// edits them in Messaging › Templates and `template.reset_to_default` restores them (BR-F19-100).
// The copy follows the §8.16 template outlines; amounts render with the `money` filter in the
// recipient's locale.

export const SEED_LOCALES = ['en', 'bs', 'hr', 'sr'] as const;
type Locale = (typeof SEED_LOCALES)[number];
type PerLocale<T> = Record<Locale, T>;

/** [subject, heading, intro, call to action label]. */
type Copy = [string, string, string, string?];

type Block =
  | 'none'
  | 'order'
  | 'fulfillment'
  | 'pickup'
  | 'bank'
  | 'refund'
  | 'gift_card'
  | 'referral_invitation'
  | 'referral_reward'
  | 'product'
  | 'code'
  | 'staff_order'
  | 'staff_generic';

const LABELS: PerLocale<Record<string, string>> = {
  en: {
    welcome_credit: 'Your store credit when you register',
    welcome_points: 'Your points when you register',
    welcome_code: 'You get a discount code when you register.',
    hi: 'Hi',
    summary: 'Order summary',
    subtotal: 'Subtotal',
    discount: 'Discount',
    shipping: 'Shipping',
    tax: 'Tax',
    total: 'Total',
    ship_to: 'Shipping address',
    carrier: 'Carrier',
    tracking: 'Tracking number',
    pickup: 'Pickup location',
    pickup_code: 'Pickup code',
    account: 'Account holder',
    iban: 'IBAN',
    reference: 'Payment reference',
    amount_due: 'Amount due',
    due: 'Pay by',
    refunded: 'Refunded amount',
    code: 'Code',
    amount: 'Amount',
    expires: 'Valid until',
    from: 'From',
    order: 'Order',
    customer: 'Customer',
    questions: 'Questions? Contact us at',
    unsubscribe: 'Unsubscribe',
  },
  bs: {
    welcome_credit: 'Vaš kredit u prodavnici kad se registrujete',
    welcome_points: 'Vaši bodovi kad se registrujete',
    welcome_code: 'Kad se registrujete, dobijate kod za popust.',
    hi: 'Zdravo',
    summary: 'Pregled narudžbe',
    subtotal: 'Međuzbir',
    discount: 'Popust',
    shipping: 'Dostava',
    tax: 'PDV',
    total: 'Ukupno',
    ship_to: 'Adresa za dostavu',
    carrier: 'Dostavljač',
    tracking: 'Broj za praćenje',
    pickup: 'Mjesto preuzimanja',
    pickup_code: 'Kod za preuzimanje',
    account: 'Vlasnik računa',
    iban: 'IBAN',
    reference: 'Poziv na broj',
    amount_due: 'Iznos za uplatu',
    due: 'Uplatiti do',
    refunded: 'Vraćeni iznos',
    code: 'Kod',
    amount: 'Iznos',
    expires: 'Vrijedi do',
    from: 'Od',
    order: 'Narudžba',
    customer: 'Kupac',
    questions: 'Imate pitanja? Pišite nam na',
    unsubscribe: 'Odjava',
  },
  hr: {
    welcome_credit: 'Vaš kredit u trgovini kad se registrirate',
    welcome_points: 'Vaši bodovi kad se registrirate',
    welcome_code: 'Kad se registrirate, dobivate kod za popust.',
    hi: 'Pozdrav',
    summary: 'Pregled narudžbe',
    subtotal: 'Međuzbroj',
    discount: 'Popust',
    shipping: 'Dostava',
    tax: 'PDV',
    total: 'Ukupno',
    ship_to: 'Adresa za dostavu',
    carrier: 'Dostavljač',
    tracking: 'Broj za praćenje',
    pickup: 'Mjesto preuzimanja',
    pickup_code: 'Kod za preuzimanje',
    account: 'Vlasnik računa',
    iban: 'IBAN',
    reference: 'Poziv na broj',
    amount_due: 'Iznos za uplatu',
    due: 'Platiti do',
    refunded: 'Vraćeni iznos',
    code: 'Kod',
    amount: 'Iznos',
    expires: 'Vrijedi do',
    from: 'Od',
    order: 'Narudžba',
    customer: 'Kupac',
    questions: 'Imate pitanja? Pišite nam na',
    unsubscribe: 'Odjava',
  },
  sr: {
    welcome_credit: 'Vaš kredit u prodavnici kad se registrujete',
    welcome_points: 'Vaši bodovi kad se registrujete',
    welcome_code: 'Kad se registrujete, dobijate kod za popust.',
    hi: 'Zdravo',
    summary: 'Pregled porudžbine',
    subtotal: 'Međuzbir',
    discount: 'Popust',
    shipping: 'Dostava',
    tax: 'PDV',
    total: 'Ukupno',
    ship_to: 'Adresa za dostavu',
    carrier: 'Dostavljač',
    tracking: 'Broj za praćenje',
    pickup: 'Mesto preuzimanja',
    pickup_code: 'Kod za preuzimanje',
    account: 'Vlasnik računa',
    iban: 'IBAN',
    reference: 'Poziv na broj',
    amount_due: 'Iznos za uplatu',
    due: 'Uplatiti do',
    refunded: 'Vraćeni iznos',
    code: 'Kod',
    amount: 'Iznos',
    expires: 'Važi do',
    from: 'Od',
    order: 'Porudžbina',
    customer: 'Kupac',
    questions: 'Imate pitanja? Pišite nam na',
    unsubscribe: 'Odjava',
  },
};

const N = '#{{ order.number }}';

const COPY: Record<string, PerLocale<Copy>> = {
  'account.welcome': {
    en: [
      'Welcome to {{ store.name }}',
      'Welcome!',
      'Your account is ready. Track your orders, save addresses and check out faster.',
      'Start shopping',
    ],
    bs: [
      'Dobro došli u {{ store.name }}',
      'Dobro došli!',
      'Vaš račun je spreman. Pratite narudžbe, sačuvajte adrese i kupujte brže.',
      'Počnite kupovinu',
    ],
    hr: [
      'Dobro došli u {{ store.name }}',
      'Dobro došli!',
      'Vaš je račun spreman. Pratite narudžbe, spremite adrese i kupujte brže.',
      'Počnite kupnju',
    ],
    sr: [
      'Dobro došli u {{ store.name }}',
      'Dobro došli!',
      'Vaš nalog je spreman. Pratite porudžbine, sačuvajte adrese i kupujte brže.',
      'Počnite kupovinu',
    ],
  },
  'account.email_confirmation': {
    en: [
      'Confirm your email address',
      'Confirm your email',
      'Please confirm your email address. The link is valid for 24 hours.',
      'Confirm email',
    ],
    bs: [
      'Potvrdite svoju e-mail adresu',
      'Potvrdite e-mail',
      'Molimo potvrdite svoju e-mail adresu. Link vrijedi 24 sata.',
      'Potvrdi e-mail',
    ],
    hr: [
      'Potvrdite svoju adresu e-pošte',
      'Potvrdite e-poštu',
      'Molimo potvrdite svoju adresu e-pošte. Poveznica vrijedi 24 sata.',
      'Potvrdi e-poštu',
    ],
    sr: [
      'Potvrdite svoju imejl adresu',
      'Potvrdite imejl',
      'Molimo potvrdite svoju imejl adresu. Link važi 24 sata.',
      'Potvrdi imejl',
    ],
  },
  'account.password_reset': {
    en: [
      'Reset your password',
      'Reset your password',
      'Use the button below to choose a new password. The link is valid for 1 hour. If you did not ask for this, you can ignore this email.',
      'Reset password',
    ],
    bs: [
      'Promjena lozinke',
      'Promijenite lozinku',
      'Kliknite na dugme ispod da odaberete novu lozinku. Link vrijedi 1 sat. Ako niste tražili promjenu, zanemarite ovu poruku.',
      'Promijeni lozinku',
    ],
    hr: [
      'Promjena lozinke',
      'Promijenite lozinku',
      'Kliknite gumb ispod da odaberete novu lozinku. Poveznica vrijedi 1 sat. Ako niste zatražili promjenu, zanemarite ovu poruku.',
      'Promijeni lozinku',
    ],
    sr: [
      'Promena lozinke',
      'Promenite lozinku',
      'Kliknite na dugme ispod da izaberete novu lozinku. Link važi 1 sat. Ako niste tražili promenu, zanemarite ovu poruku.',
      'Promeni lozinku',
    ],
  },
  'account.password_changed': {
    en: [
      'Your password was changed',
      'Password changed',
      'The password of your account was just changed. If this was not you, contact us right away.',
    ],
    bs: [
      'Vaša lozinka je promijenjena',
      'Lozinka promijenjena',
      'Lozinka vašeg računa je upravo promijenjena. Ako to niste bili vi, odmah nas kontaktirajte.',
    ],
    hr: [
      'Vaša je lozinka promijenjena',
      'Lozinka promijenjena',
      'Lozinka vašeg računa upravo je promijenjena. Ako to niste bili vi, odmah nas kontaktirajte.',
    ],
    sr: [
      'Vaša lozinka je promenjena',
      'Lozinka promenjena',
      'Lozinka vašeg naloga je upravo promenjena. Ako to niste bili vi, odmah nas kontaktirajte.',
    ],
  },
  'account.email_change_requested': {
    en: [
      'Confirm your new email address',
      'Confirm your new email',
      'Confirm this address to use it for your account.',
      'Confirm new email',
    ],
    bs: [
      'Potvrdite novu e-mail adresu',
      'Potvrdite novi e-mail',
      'Potvrdite ovu adresu da biste je koristili za svoj račun.',
      'Potvrdi novi e-mail',
    ],
    hr: [
      'Potvrdite novu adresu e-pošte',
      'Potvrdite novu e-poštu',
      'Potvrdite ovu adresu kako biste je koristili za svoj račun.',
      'Potvrdi novu e-poštu',
    ],
    sr: [
      'Potvrdite novu imejl adresu',
      'Potvrdite novi imejl',
      'Potvrdite ovu adresu da biste je koristili za svoj nalog.',
      'Potvrdi novi imejl',
    ],
  },
  'account.email_changed': {
    en: [
      'Your email address was changed',
      'Email address changed',
      'The email address of your account was changed. If this was not you, contact us right away.',
    ],
    bs: [
      'Vaša e-mail adresa je promijenjena',
      'E-mail adresa promijenjena',
      'E-mail adresa vašeg računa je promijenjena. Ako to niste bili vi, odmah nas kontaktirajte.',
    ],
    hr: [
      'Vaša adresa e-pošte je promijenjena',
      'Adresa e-pošte promijenjena',
      'Adresa e-pošte vašeg računa je promijenjena. Ako to niste bili vi, odmah nas kontaktirajte.',
    ],
    sr: [
      'Vaša imejl adresa je promenjena',
      'Imejl adresa promenjena',
      'Imejl adresa vašeg naloga je promenjena. Ako to niste bili vi, odmah nas kontaktirajte.',
    ],
  },
  'account.magic_link': {
    en: [
      'Your sign-in link',
      'Sign in',
      'Use the button below to sign in. The link is valid for 15 minutes.',
      'Sign in',
    ],
    bs: [
      'Vaš link za prijavu',
      'Prijava',
      'Kliknite na dugme ispod za prijavu. Link vrijedi 15 minuta.',
      'Prijavi se',
    ],
    hr: [
      'Vaša poveznica za prijavu',
      'Prijava',
      'Kliknite gumb ispod za prijavu. Poveznica vrijedi 15 minuta.',
      'Prijavi se',
    ],
    sr: [
      'Vaš link za prijavu',
      'Prijava',
      'Kliknite na dugme ispod za prijavu. Link važi 15 minuta.',
      'Prijavi se',
    ],
  },
  'account.otp_code': {
    en: [
      'Your sign-in code',
      'Your code',
      'Enter this code to continue. It is valid for 10 minutes.',
    ],
    bs: ['Vaš kod za prijavu', 'Vaš kod', 'Unesite ovaj kod za nastavak. Vrijedi 10 minuta.'],
    hr: ['Vaš kod za prijavu', 'Vaš kod', 'Unesite ovaj kod za nastavak. Vrijedi 10 minuta.'],
    sr: ['Vaš kod za prijavu', 'Vaš kod', 'Unesite ovaj kod za nastavak. Važi 10 minuta.'],
  },
  'account.data_export_ready': {
    en: [
      'Your data export is ready',
      'Your data is ready',
      'You can download your data for the next 7 days.',
      'Download',
    ],
    bs: [
      'Izvoz vaših podataka je spreman',
      'Vaši podaci su spremni',
      'Svoje podatke možete preuzeti u narednih 7 dana.',
      'Preuzmi',
    ],
    hr: [
      'Izvoz vaših podataka je spreman',
      'Vaši su podaci spremni',
      'Svoje podatke možete preuzeti u sljedećih 7 dana.',
      'Preuzmi',
    ],
    sr: [
      'Izvoz vaših podataka je spreman',
      'Vaši podaci su spremni',
      'Svoje podatke možete preuzeti u narednih 7 dana.',
      'Preuzmi',
    ],
  },
  'account.deletion_confirmed': {
    en: [
      'Your account was deleted',
      'Account deleted',
      'Your account and personal data have been deleted. Thank you for shopping with us.',
    ],
    bs: [
      'Vaš račun je obrisan',
      'Račun obrisan',
      'Vaš račun i lični podaci su obrisani. Hvala što ste kupovali kod nas.',
    ],
    hr: [
      'Vaš je račun obrisan',
      'Račun obrisan',
      'Vaš račun i osobni podaci su obrisani. Hvala što ste kupovali kod nas.',
    ],
    sr: [
      'Vaš nalog je obrisan',
      'Nalog obrisan',
      'Vaš nalog i lični podaci su obrisani. Hvala što ste kupovali kod nas.',
    ],
  },
  'consent.double_opt_in_confirmation': {
    en: [
      'Please confirm your subscription',
      'Confirm your subscription',
      'Click the button below to start receiving our news. If you did not sign up, ignore this email.',
      'Confirm subscription',
    ],
    bs: [
      'Potvrdite pretplatu',
      'Potvrdite pretplatu',
      'Kliknite na dugme ispod da biste počeli primati naše novosti. Ako se niste prijavili, zanemarite ovu poruku.',
      'Potvrdi pretplatu',
    ],
    hr: [
      'Potvrdite pretplatu',
      'Potvrdite pretplatu',
      'Kliknite gumb ispod kako biste počeli primati naše novosti. Ako se niste prijavili, zanemarite ovu poruku.',
      'Potvrdi pretplatu',
    ],
    sr: [
      'Potvrdite pretplatu',
      'Potvrdite pretplatu',
      'Kliknite na dugme ispod da biste počeli da primate naše novosti. Ako se niste prijavili, zanemarite ovu poruku.',
      'Potvrdi pretplatu',
    ],
  },
  'order.confirmation': {
    en: [
      `Order ${N} confirmed`,
      'Thank you for your order!',
      `We have received your order ${N} and will let you know when it ships.`,
      'View order',
    ],
    bs: [
      `Narudžba ${N} je potvrđena`,
      'Hvala na narudžbi!',
      `Primili smo vašu narudžbu ${N} i javit ćemo vam kada bude poslana.`,
      'Pogledaj narudžbu',
    ],
    hr: [
      `Narudžba ${N} je potvrđena`,
      'Hvala na narudžbi!',
      `Primili smo vašu narudžbu ${N} i javit ćemo vam kada bude poslana.`,
      'Pogledaj narudžbu',
    ],
    sr: [
      `Porudžbina ${N} je potvrđena`,
      'Hvala na porudžbini!',
      `Primili smo vašu porudžbinu ${N} i javićemo vam kada bude poslata.`,
      'Pogledaj porudžbinu',
    ],
  },
  'order.bank_transfer_instructions': {
    en: [
      `Payment details for order ${N}`,
      'Complete your payment',
      `Please transfer the amount below to complete order ${N}.`,
    ],
    bs: [
      `Podaci za uplatu narudžbe ${N}`,
      'Dovršite plaćanje',
      `Molimo uplatite iznos ispod da biste dovršili narudžbu ${N}.`,
    ],
    hr: [
      `Podaci za uplatu narudžbe ${N}`,
      'Dovršite plaćanje',
      `Molimo uplatite iznos ispod kako biste dovršili narudžbu ${N}.`,
    ],
    sr: [
      `Podaci za uplatu porudžbine ${N}`,
      'Završite plaćanje',
      `Molimo uplatite iznos ispod da biste završili porudžbinu ${N}.`,
    ],
  },
  'order.bank_transfer_reminder': {
    en: [
      `Reminder: payment for order ${N}`,
      'Your payment is still pending',
      `We have not received the payment for order ${N} yet.`,
    ],
    bs: [
      `Podsjetnik: uplata za narudžbu ${N}`,
      'Uplata još nije evidentirana',
      `Još nismo primili uplatu za narudžbu ${N}.`,
    ],
    hr: [
      `Podsjetnik: uplata za narudžbu ${N}`,
      'Uplata još nije evidentirana',
      `Još nismo primili uplatu za narudžbu ${N}.`,
    ],
    sr: [
      `Podsetnik: uplata za porudžbinu ${N}`,
      'Uplata još nije evidentirana',
      `Još nismo primili uplatu za porudžbinu ${N}.`,
    ],
  },
  'order.payment_received': {
    en: [
      `Payment received for order ${N}`,
      'Payment received',
      `Thank you, we have received the payment for order ${N}.`,
      'View order',
    ],
    bs: [
      `Uplata za narudžbu ${N} je primljena`,
      'Uplata primljena',
      `Hvala, primili smo uplatu za narudžbu ${N}.`,
      'Pogledaj narudžbu',
    ],
    hr: [
      `Uplata za narudžbu ${N} je primljena`,
      'Uplata primljena',
      `Hvala, primili smo uplatu za narudžbu ${N}.`,
      'Pogledaj narudžbu',
    ],
    sr: [
      `Uplata za porudžbinu ${N} je primljena`,
      'Uplata primljena',
      `Hvala, primili smo uplatu za porudžbinu ${N}.`,
      'Pogledaj porudžbinu',
    ],
  },
  'order.payment_failed': {
    en: [
      `Payment for order ${N} failed`,
      'Your payment did not go through',
      `The payment for order ${N} failed. You can try again or choose another payment method.`,
      'Pay now',
    ],
    bs: [
      `Plaćanje narudžbe ${N} nije uspjelo`,
      'Plaćanje nije uspjelo',
      `Plaćanje narudžbe ${N} nije uspjelo. Pokušajte ponovo ili odaberite drugi način plaćanja.`,
      'Plati sada',
    ],
    hr: [
      `Plaćanje narudžbe ${N} nije uspjelo`,
      'Plaćanje nije uspjelo',
      `Plaćanje narudžbe ${N} nije uspjelo. Pokušajte ponovno ili odaberite drugi način plaćanja.`,
      'Plati sada',
    ],
    sr: [
      `Plaćanje porudžbine ${N} nije uspelo`,
      'Plaćanje nije uspelo',
      `Plaćanje porudžbine ${N} nije uspelo. Pokušajte ponovo ili izaberite drugi način plaćanja.`,
      'Plati sada',
    ],
  },
  'order.payment_link': {
    en: [
      `Pay for order ${N}`,
      'Your order is ready for payment',
      `Use the button below to pay for order ${N}.`,
      'Pay now',
    ],
    bs: [
      `Plaćanje narudžbe ${N}`,
      'Vaša narudžba čeka plaćanje',
      `Kliknite na dugme ispod da platite narudžbu ${N}.`,
      'Plati sada',
    ],
    hr: [
      `Plaćanje narudžbe ${N}`,
      'Vaša narudžba čeka plaćanje',
      `Kliknite gumb ispod da platite narudžbu ${N}.`,
      'Plati sada',
    ],
    sr: [
      `Plaćanje porudžbine ${N}`,
      'Vaša porudžbina čeka plaćanje',
      `Kliknite na dugme ispod da platite porudžbinu ${N}.`,
      'Plati sada',
    ],
  },
  'order.edited': {
    en: [
      `Order ${N} was updated`,
      'Your order was updated',
      `Order ${N} was changed. Here is the updated summary.`,
      'View order',
    ],
    bs: [
      `Narudžba ${N} je izmijenjena`,
      'Vaša narudžba je izmijenjena',
      `Narudžba ${N} je izmijenjena. Ovo je ažurirani pregled.`,
      'Pogledaj narudžbu',
    ],
    hr: [
      `Narudžba ${N} je izmijenjena`,
      'Vaša je narudžba izmijenjena',
      `Narudžba ${N} je izmijenjena. Ovo je ažurirani pregled.`,
      'Pogledaj narudžbu',
    ],
    sr: [
      `Porudžbina ${N} je izmenjena`,
      'Vaša porudžbina je izmenjena',
      `Porudžbina ${N} je izmenjena. Ovo je ažurirani pregled.`,
      'Pogledaj porudžbinu',
    ],
  },
  'order.cancelled': {
    en: [
      `Order ${N} was cancelled`,
      'Your order was cancelled',
      `Order ${N} was cancelled. If you already paid, the refund follows separately.`,
    ],
    bs: [
      `Narudžba ${N} je otkazana`,
      'Vaša narudžba je otkazana',
      `Narudžba ${N} je otkazana. Ako ste već platili, povrat novca slijedi zasebno.`,
    ],
    hr: [
      `Narudžba ${N} je otkazana`,
      'Vaša je narudžba otkazana',
      `Narudžba ${N} je otkazana. Ako ste već platili, povrat novca slijedi zasebno.`,
    ],
    sr: [
      `Porudžbina ${N} je otkazana`,
      'Vaša porudžbina je otkazana',
      `Porudžbina ${N} je otkazana. Ako ste već platili, povraćaj novca sledi posebno.`,
    ],
  },
  'order.fulfillment_shipped': {
    en: [
      `Order ${N} is on its way`,
      'Your order has shipped',
      `Good news: order ${N} is on its way.`,
      'Track shipment',
    ],
    bs: [
      `Narudžba ${N} je na putu`,
      'Vaša narudžba je poslana',
      `Dobre vijesti: narudžba ${N} je na putu.`,
      'Prati pošiljku',
    ],
    hr: [
      `Narudžba ${N} je na putu`,
      'Vaša je narudžba poslana',
      `Dobre vijesti: narudžba ${N} je na putu.`,
      'Prati pošiljku',
    ],
    sr: [
      `Porudžbina ${N} je na putu`,
      'Vaša porudžbina je poslata',
      `Dobre vesti: porudžbina ${N} je na putu.`,
      'Prati pošiljku',
    ],
  },
  'order.out_for_delivery': {
    en: [
      `Order ${N} arrives today`,
      'Arriving today',
      `Order ${N} is out for delivery.`,
      'Track shipment',
    ],
    bs: [
      `Narudžba ${N} stiže danas`,
      'Stiže danas',
      `Narudžba ${N} je u dostavi.`,
      'Prati pošiljku',
    ],
    hr: [
      `Narudžba ${N} stiže danas`,
      'Stiže danas',
      `Narudžba ${N} je u dostavi.`,
      'Prati pošiljku',
    ],
    sr: [
      `Porudžbina ${N} stiže danas`,
      'Stiže danas',
      `Porudžbina ${N} je u dostavi.`,
      'Prati pošiljku',
    ],
  },
  'order.delivered': {
    en: [
      `Order ${N} was delivered`,
      'Your order was delivered',
      `Order ${N} was delivered. We hope you enjoy it.`,
      'View order',
    ],
    bs: [
      `Narudžba ${N} je isporučena`,
      'Vaša narudžba je isporučena',
      `Narudžba ${N} je isporučena. Nadamo se da ste zadovoljni.`,
      'Pogledaj narudžbu',
    ],
    hr: [
      `Narudžba ${N} je isporučena`,
      'Vaša je narudžba isporučena',
      `Narudžba ${N} je isporučena. Nadamo se da ste zadovoljni.`,
      'Pogledaj narudžbu',
    ],
    sr: [
      `Porudžbina ${N} je isporučena`,
      'Vaša porudžbina je isporučena',
      `Porudžbina ${N} je isporučena. Nadamo se da ste zadovoljni.`,
      'Pogledaj porudžbinu',
    ],
  },
  'order.ready_for_pickup': {
    en: [`Order ${N} is ready for pickup`, 'Ready for pickup', `Order ${N} is waiting for you.`],
    bs: [
      `Narudžba ${N} je spremna za preuzimanje`,
      'Spremno za preuzimanje',
      `Narudžba ${N} vas čeka.`,
    ],
    hr: [
      `Narudžba ${N} je spremna za preuzimanje`,
      'Spremno za preuzimanje',
      `Narudžba ${N} vas čeka.`,
    ],
    sr: [
      `Porudžbina ${N} je spremna za preuzimanje`,
      'Spremno za preuzimanje',
      `Porudžbina ${N} vas čeka.`,
    ],
  },
  'order.digital_download': {
    en: [
      `Your downloads for order ${N}`,
      'Your downloads are ready',
      `The files of order ${N} are ready to download.`,
      'View order',
    ],
    bs: [
      `Preuzimanja za narudžbu ${N}`,
      'Vaša preuzimanja su spremna',
      `Datoteke narudžbe ${N} su spremne za preuzimanje.`,
      'Pogledaj narudžbu',
    ],
    hr: [
      `Preuzimanja za narudžbu ${N}`,
      'Vaša su preuzimanja spremna',
      `Datoteke narudžbe ${N} spremne su za preuzimanje.`,
      'Pogledaj narudžbu',
    ],
    sr: [
      `Preuzimanja za porudžbinu ${N}`,
      'Vaša preuzimanja su spremna',
      `Datoteke porudžbine ${N} su spremne za preuzimanje.`,
      'Pogledaj porudžbinu',
    ],
  },
  'order.refund_issued': {
    en: [
      `Refund for order ${N}`,
      'Your refund is on its way',
      `We have refunded part or all of order ${N}. Depending on your bank it can take a few days to appear.`,
    ],
    bs: [
      `Povrat novca za narudžbu ${N}`,
      'Povrat novca je u toku',
      `Izvršili smo povrat novca za narudžbu ${N}. Zavisno od banke, može proći nekoliko dana.`,
    ],
    hr: [
      `Povrat novca za narudžbu ${N}`,
      'Povrat novca je u tijeku',
      `Izvršili smo povrat novca za narudžbu ${N}. Ovisno o banci, može proći nekoliko dana.`,
    ],
    sr: [
      `Povraćaj novca za porudžbinu ${N}`,
      'Povraćaj novca je u toku',
      `Izvršili smo povraćaj novca za porudžbinu ${N}. U zavisnosti od banke, može proći nekoliko dana.`,
    ],
  },
  'order.return_requested': {
    en: [
      `We received your return request for order ${N}`,
      'Return request received',
      'We will review your request and get back to you with the next steps.',
    ],
    bs: [
      `Primili smo zahtjev za povrat narudžbe ${N}`,
      'Zahtjev za povrat primljen',
      'Pregledat ćemo vaš zahtjev i javiti vam sljedeće korake.',
    ],
    hr: [
      `Primili smo zahtjev za povrat narudžbe ${N}`,
      'Zahtjev za povrat primljen',
      'Pregledat ćemo vaš zahtjev i javiti vam sljedeće korake.',
    ],
    sr: [
      `Primili smo zahtev za povraćaj porudžbine ${N}`,
      'Zahtev za povraćaj primljen',
      'Pregledaćemo vaš zahtev i javiti vam sledeće korake.',
    ],
  },
  'order.return_approved': {
    en: [
      `Your return for order ${N} was approved`,
      'Return approved',
      'Please send the items back following the instructions below.',
    ],
    bs: [
      `Povrat narudžbe ${N} je odobren`,
      'Povrat odobren',
      'Molimo pošaljite artikle nazad prema uputama ispod.',
    ],
    hr: [
      `Povrat narudžbe ${N} je odobren`,
      'Povrat odobren',
      'Molimo pošaljite artikle natrag prema uputama ispod.',
    ],
    sr: [
      `Povraćaj porudžbine ${N} je odobren`,
      'Povraćaj odobren',
      'Molimo pošaljite artikle nazad prema uputstvima ispod.',
    ],
  },
  'order.return_deadline': {
    en: [
      `Send back your return for order ${N}`,
      'Your return is waiting',
      'Please send the items back by {{ trigger.return.return_deadline_at | date }}. After that date the return is cancelled.',
    ],
    bs: [
      `Pošaljite artikle za povrat narudžbe ${N}`,
      'Vaš povrat čeka',
      'Molimo pošaljite artikle nazad do {{ trigger.return.return_deadline_at | date }}. Nakon tog datuma povrat se otkazuje.',
    ],
    hr: [
      `Pošaljite artikle za povrat narudžbe ${N}`,
      'Vaš povrat čeka',
      'Molimo pošaljite artikle natrag do {{ trigger.return.return_deadline_at | date }}. Nakon tog datuma povrat se otkazuje.',
    ],
    sr: [
      `Pošaljite artikle za povraćaj porudžbine ${N}`,
      'Vaš povraćaj čeka',
      'Molimo pošaljite artikle nazad do {{ trigger.return.return_deadline_at | date }}. Nakon tog datuma povraćaj se otkazuje.',
    ],
  },
  'order.return_received': {
    en: [
      `We received your return for order ${N}`,
      'Return received',
      'We are inspecting the items and will let you know the result shortly.',
    ],
    bs: [
      `Primili smo povrat narudžbe ${N}`,
      'Povrat primljen',
      'Pregledamo artikle i uskoro ćemo vam javiti rezultat.',
    ],
    hr: [
      `Primili smo povrat narudžbe ${N}`,
      'Povrat primljen',
      'Pregledavamo artikle i uskoro ćemo vam javiti rezultat.',
    ],
    sr: [
      `Primili smo povraćaj porudžbine ${N}`,
      'Povraćaj primljen',
      'Pregledamo artikle i uskoro ćemo vam javiti rezultat.',
    ],
  },
  'order.invoice_available': {
    en: [
      `Invoice for order ${N}`,
      'Your invoice is ready',
      `The invoice for order ${N} is ready.`,
      'View order',
    ],
    bs: [
      `Račun za narudžbu ${N}`,
      'Vaš račun je spreman',
      `Račun za narudžbu ${N} je spreman.`,
      'Pogledaj narudžbu',
    ],
    hr: [
      `Račun za narudžbu ${N}`,
      'Vaš je račun spreman',
      `Račun za narudžbu ${N} je spreman.`,
      'Pogledaj narudžbu',
    ],
    sr: [
      `Račun za porudžbinu ${N}`,
      'Vaš račun je spreman',
      `Račun za porudžbinu ${N} je spreman.`,
      'Pogledaj porudžbinu',
    ],
  },
  'gift_card.delivery': {
    en: [
      'You received a gift card',
      'A gift card for you',
      'Someone sent you a gift card for {{ store.name }}.',
      'Redeem',
    ],
    bs: [
      'Dobili ste poklon karticu',
      'Poklon kartica za vas',
      'Neko vam je poslao poklon karticu za {{ store.name }}.',
      'Iskoristi',
    ],
    hr: [
      'Dobili ste poklon karticu',
      'Poklon kartica za vas',
      'Netko vam je poslao poklon karticu za {{ store.name }}.',
      'Iskoristi',
    ],
    sr: [
      'Dobili ste poklon karticu',
      'Poklon kartica za vas',
      'Neko vam je poslao poklon karticu za {{ store.name }}.',
      'Iskoristi',
    ],
  },
  'gift_card.purchased': {
    en: [
      'Your gift card is on its way',
      'Gift card purchased',
      'Thank you! The gift card will be delivered to its recipient as scheduled.',
    ],
    bs: [
      'Vaša poklon kartica je na putu',
      'Poklon kartica kupljena',
      'Hvala! Poklon kartica će biti dostavljena primaocu kako je zakazano.',
    ],
    hr: [
      'Vaša poklon kartica je na putu',
      'Poklon kartica kupljena',
      'Hvala! Poklon kartica bit će dostavljena primatelju kako je zakazano.',
    ],
    sr: [
      'Vaša poklon kartica je na putu',
      'Poklon kartica kupljena',
      'Hvala! Poklon kartica će biti dostavljena primaocu kako je zakazano.',
    ],
  },
  'stock.back_in_stock': {
    en: [
      '{{ product.name }} is back in stock',
      'It is back!',
      '{{ product.name }} is available again. Get it before it sells out.',
      'Shop now',
    ],
    bs: [
      '{{ product.name }} je ponovo dostupan',
      'Ponovo dostupno!',
      '{{ product.name }} je ponovo dostupan. Kupite prije nego što ponestane.',
      'Kupi sada',
    ],
    hr: [
      '{{ product.name }} je ponovno dostupan',
      'Ponovno dostupno!',
      '{{ product.name }} je ponovno dostupan. Kupite prije nego što ponestane.',
      'Kupi sada',
    ],
    sr: [
      '{{ product.name }} je ponovo dostupan',
      'Ponovo dostupno!',
      '{{ product.name }} je ponovo dostupan. Kupite pre nego što ponestane.',
      'Kupi sada',
    ],
  },
  'review.request': {
    en: [
      'How was your order?',
      'Tell us what you think',
      'Your opinion helps other shoppers. Rate the products of order #{{ order.number }}.',
      'Write a review',
    ],
    bs: [
      'Kako vam se dopala narudžba?',
      'Recite nam svoje mišljenje',
      'Vaše mišljenje pomaže drugim kupcima. Ocijenite proizvode iz narudžbe #{{ order.number }}.',
      'Napiši recenziju',
    ],
    hr: [
      'Kako vam se svidjela narudžba?',
      'Recite nam svoje mišljenje',
      'Vaše mišljenje pomaže drugim kupcima. Ocijenite proizvode iz narudžbe #{{ order.number }}.',
      'Napiši recenziju',
    ],
    sr: [
      'Kako vam se dopala porudžbina?',
      'Recite nam svoje mišljenje',
      'Vaše mišljenje pomaže drugim kupcima. Ocenite proizvode iz porudžbine #{{ order.number }}.',
      'Napiši recenziju',
    ],
  },
  'loyalty.reward_redeemed': {
    en: ['Your reward is ready', 'Enjoy your reward', 'Use the code below at checkout.'],
    bs: ['Vaša nagrada je spremna', 'Uživajte u nagradi', 'Iskoristite kod ispod pri plaćanju.'],
    hr: ['Vaša je nagrada spremna', 'Uživajte u nagradi', 'Iskoristite kod ispod pri plaćanju.'],
    sr: ['Vaša nagrada je spremna', 'Uživajte u nagradi', 'Iskoristite kod ispod pri plaćanju.'],
  },
  'loyalty.points_earned': {
    en: [
      'You earned points',
      'Points earned',
      'You earned {{ trigger.points }} points. Your balance is {{ trigger.balance }} points.',
    ],
    bs: [
      'Osvojili ste bodove',
      'Bodovi osvojeni',
      'Osvojili ste {{ trigger.points }} bodova. Vaše stanje je {{ trigger.balance }} bodova.',
    ],
    hr: [
      'Osvojili ste bodove',
      'Bodovi osvojeni',
      'Osvojili ste {{ trigger.points }} bodova. Vaše stanje je {{ trigger.balance }} bodova.',
    ],
    sr: [
      'Osvojili ste poene',
      'Poeni osvojeni',
      'Osvojili ste {{ trigger.points }} poena. Vaše stanje je {{ trigger.balance }} poena.',
    ],
  },
  'referral.invitation': {
    en: [
      '{{ trigger.referrer_name }} invited you to {{ store.name }}',
      'You are invited',
      '{{ trigger.referrer_name | escape }} thinks you will like {{ store.name }}.',
      'Accept invitation',
    ],
    bs: [
      '{{ trigger.referrer_name }} vas poziva u {{ store.name }}',
      'Pozvani ste',
      '{{ trigger.referrer_name | escape }} misli da će vam se dopasti {{ store.name }}.',
      'Prihvati poziv',
    ],
    hr: [
      '{{ trigger.referrer_name }} vas poziva u {{ store.name }}',
      'Pozvani ste',
      '{{ trigger.referrer_name | escape }} misli da će vam se svidjeti {{ store.name }}.',
      'Prihvati poziv',
    ],
    sr: [
      '{{ trigger.referrer_name }} vas poziva u {{ store.name }}',
      'Pozvani ste',
      '{{ trigger.referrer_name | escape }} misli da će vam se dopasti {{ store.name }}.',
      'Prihvati poziv',
    ],
  },
  'referral.reward_earned': {
    en: [
      'You earned a referral reward',
      'Thank you for the referral',
      'A friend you invited placed an order. Your reward is ready.',
    ],
    bs: [
      'Osvojili ste nagradu za preporuku',
      'Hvala na preporuci',
      'Prijatelj kojeg ste pozvali je naručio. Vaša nagrada je spremna.',
    ],
    hr: [
      'Osvojili ste nagradu za preporuku',
      'Hvala na preporuci',
      'Prijatelj kojeg ste pozvali je naručio. Vaša je nagrada spremna.',
    ],
    sr: [
      'Osvojili ste nagradu za preporuku',
      'Hvala na preporuci',
      'Prijatelj kog ste pozvali je poručio. Vaša nagrada je spremna.',
    ],
  },
  'staff.new_order': {
    en: [`New order ${N}`, `New order ${N}`, 'A new order was placed.', 'Open order'],
    bs: [
      `Nova narudžba ${N}`,
      `Nova narudžba ${N}`,
      'Zaprimljena je nova narudžba.',
      'Otvori narudžbu',
    ],
    hr: [
      `Nova narudžba ${N}`,
      `Nova narudžba ${N}`,
      'Zaprimljena je nova narudžba.',
      'Otvori narudžbu',
    ],
    sr: [
      `Nova porudžbina ${N}`,
      `Nova porudžbina ${N}`,
      'Primljena je nova porudžbina.',
      'Otvori porudžbinu',
    ],
  },
  'staff.high_value_order': {
    en: [
      `High-value order ${N}`,
      `High-value order ${N}`,
      'An order above your threshold was placed.',
      'Open order',
    ],
    bs: [
      `Narudžba visoke vrijednosti ${N}`,
      `Narudžba visoke vrijednosti ${N}`,
      'Zaprimljena je narudžba iznad vašeg praga.',
      'Otvori narudžbu',
    ],
    hr: [
      `Narudžba visoke vrijednosti ${N}`,
      `Narudžba visoke vrijednosti ${N}`,
      'Zaprimljena je narudžba iznad vašeg praga.',
      'Otvori narudžbu',
    ],
    sr: [
      `Porudžbina visoke vrednosti ${N}`,
      `Porudžbina visoke vrednosti ${N}`,
      'Primljena je porudžbina iznad vašeg praga.',
      'Otvori porudžbinu',
    ],
  },
  'staff.low_stock': {
    en: [
      'Low stock: {{ trigger.sku }}',
      'Low stock',
      '{{ trigger.sku }} is below its reorder point ({{ trigger.available }} available).',
    ],
    bs: [
      'Niske zalihe: {{ trigger.sku }}',
      'Niske zalihe',
      '{{ trigger.sku }} je ispod tačke ponovne narudžbe ({{ trigger.available }} dostupno).',
    ],
    hr: [
      'Niske zalihe: {{ trigger.sku }}',
      'Niske zalihe',
      '{{ trigger.sku }} je ispod točke ponovne narudžbe ({{ trigger.available }} dostupno).',
    ],
    sr: [
      'Niske zalihe: {{ trigger.sku }}',
      'Niske zalihe',
      '{{ trigger.sku }} je ispod tačke ponovne porudžbine ({{ trigger.available }} dostupno).',
    ],
  },
  'staff.payment_failed': {
    en: [
      `Payment failed for order ${N}`,
      'Payment failed',
      `A payment for order ${N} failed.`,
      'Open order',
    ],
    bs: [
      `Plaćanje nije uspjelo za narudžbu ${N}`,
      'Plaćanje nije uspjelo',
      `Plaćanje za narudžbu ${N} nije uspjelo.`,
      'Otvori narudžbu',
    ],
    hr: [
      `Plaćanje nije uspjelo za narudžbu ${N}`,
      'Plaćanje nije uspjelo',
      `Plaćanje za narudžbu ${N} nije uspjelo.`,
      'Otvori narudžbu',
    ],
    sr: [
      `Plaćanje nije uspelo za porudžbinu ${N}`,
      'Plaćanje nije uspelo',
      `Plaćanje za porudžbinu ${N} nije uspelo.`,
      'Otvori porudžbinu',
    ],
  },
  'staff.new_return': {
    en: [
      `Return requested for order ${N}`,
      'New return request',
      `A customer asked to return items of order ${N}.`,
      'Open order',
    ],
    bs: [
      `Zahtjev za povrat za narudžbu ${N}`,
      'Novi zahtjev za povrat',
      `Kupac je zatražio povrat artikala iz narudžbe ${N}.`,
      'Otvori narudžbu',
    ],
    hr: [
      `Zahtjev za povrat za narudžbu ${N}`,
      'Novi zahtjev za povrat',
      `Kupac je zatražio povrat artikala iz narudžbe ${N}.`,
      'Otvori narudžbu',
    ],
    sr: [
      `Zahtev za povraćaj za porudžbinu ${N}`,
      'Novi zahtev za povraćaj',
      `Kupac je zatražio povraćaj artikala iz porudžbine ${N}.`,
      'Otvori porudžbinu',
    ],
  },
  'staff.dispute_opened': {
    en: [
      'Payment dispute opened',
      'Dispute opened',
      'A customer disputed a payment. Submit evidence before the due date.',
      'Open',
    ],
    bs: [
      'Otvoren spor oko plaćanja',
      'Spor otvoren',
      'Kupac je osporio plaćanje. Pošaljite dokaze prije roka.',
      'Otvori',
    ],
    hr: [
      'Otvoren spor oko plaćanja',
      'Spor otvoren',
      'Kupac je osporio plaćanje. Pošaljite dokaze prije roka.',
      'Otvori',
    ],
    sr: [
      'Otvoren spor oko plaćanja',
      'Spor otvoren',
      'Kupac je osporio plaćanje. Pošaljite dokaze pre roka.',
      'Otvori',
    ],
  },
  'staff.integration_error': {
    en: [
      'Integration problem: {{ trigger.integration }}',
      'An integration needs attention',
      '{{ trigger.integration }}: {{ trigger.error }}',
      'Fix it',
    ],
    bs: [
      'Problem s integracijom: {{ trigger.integration }}',
      'Integracija zahtijeva pažnju',
      '{{ trigger.integration }}: {{ trigger.error }}',
      'Riješi',
    ],
    hr: [
      'Problem s integracijom: {{ trigger.integration }}',
      'Integracija zahtijeva pažnju',
      '{{ trigger.integration }}: {{ trigger.error }}',
      'Riješi',
    ],
    sr: [
      'Problem sa integracijom: {{ trigger.integration }}',
      'Integracija zahteva pažnju',
      '{{ trigger.integration }}: {{ trigger.error }}',
      'Reši',
    ],
  },
  'staff.review_submitted': {
    en: [
      'New review to moderate',
      'New review',
      'A new review ({{ trigger.rating }}/5) is waiting for moderation.',
      'Open',
    ],
    bs: [
      'Nova recenzija za moderaciju',
      'Nova recenzija',
      'Nova recenzija ({{ trigger.rating }}/5) čeka moderaciju.',
      'Otvori',
    ],
    hr: [
      'Nova recenzija za moderaciju',
      'Nova recenzija',
      'Nova recenzija ({{ trigger.rating }}/5) čeka moderaciju.',
      'Otvori',
    ],
    sr: [
      'Nova recenzija za moderaciju',
      'Nova recenzija',
      'Nova recenzija ({{ trigger.rating }}/5) čeka moderaciju.',
      'Otvori',
    ],
  },
  'staff.automation_alert': {
    en: [
      'Automation alert: {{ trigger.object }}',
      'An automation needs attention',
      '{{ trigger.object }}: {{ trigger.metric }}',
      'Open',
    ],
    bs: [
      'Upozorenje automatizacije: {{ trigger.object }}',
      'Automatizacija zahtijeva pažnju',
      '{{ trigger.object }}: {{ trigger.metric }}',
      'Otvori',
    ],
    hr: [
      'Upozorenje automatizacije: {{ trigger.object }}',
      'Automatizacija zahtijeva pažnju',
      '{{ trigger.object }}: {{ trigger.metric }}',
      'Otvori',
    ],
    sr: [
      'Upozorenje automatizacije: {{ trigger.object }}',
      'Automatizacija zahteva pažnju',
      '{{ trigger.object }}: {{ trigger.metric }}',
      'Otvori',
    ],
  },
  'staff.weekly_digest': {
    en: [
      'Your weekly store summary',
      'Weekly summary',
      'Here is how {{ store.name }} did last week.',
    ],
    bs: [
      'Vaš sedmični pregled prodavnice',
      'Sedmični pregled',
      'Evo kako je {{ store.name }} poslovala prošle sedmice.',
    ],
    hr: [
      'Vaš tjedni pregled trgovine',
      'Tjedni pregled',
      'Evo kako je {{ store.name }} poslovala prošlog tjedna.',
    ],
    sr: [
      'Vaš nedeljni pregled prodavnice',
      'Nedeljni pregled',
      'Evo kako je {{ store.name }} poslovala prošle nedelje.',
    ],
  },
};

const SMS: Record<string, PerLocale<string>> = {
  'account.otp_code': {
    en: '{{ store.name }}: your code is {{ trigger.code }}. Valid for 10 minutes.',
    bs: '{{ store.name }}: vaš kod je {{ trigger.code }}. Vrijedi 10 minuta.',
    hr: '{{ store.name }}: vaš kod je {{ trigger.code }}. Vrijedi 10 minuta.',
    sr: '{{ store.name }}: vaš kod je {{ trigger.code }}. Važi 10 minuta.',
  },
  'consent.double_opt_in_confirmation': {
    en: '{{ store.name }}: reply YES to confirm your subscription.',
    bs: '{{ store.name }}: odgovorite DA da potvrdite pretplatu.',
    hr: '{{ store.name }}: odgovorite DA kako biste potvrdili pretplatu.',
    sr: '{{ store.name }}: odgovorite DA da potvrdite pretplatu.',
  },
  'order.fulfillment_shipped': {
    en: '{{ store.name }}: order #{{ order.number }} has shipped. {{ fulfillment.tracking_url }}',
    bs: '{{ store.name }}: narudžba #{{ order.number }} je poslana. {{ fulfillment.tracking_url }}',
    hr: '{{ store.name }}: narudžba #{{ order.number }} je poslana. {{ fulfillment.tracking_url }}',
    sr: '{{ store.name }}: porudžbina #{{ order.number }} je poslata. {{ fulfillment.tracking_url }}',
  },
  'order.out_for_delivery': {
    en: '{{ store.name }}: order #{{ order.number }} arrives today. {{ fulfillment.tracking_url }}',
    bs: '{{ store.name }}: narudžba #{{ order.number }} stiže danas. {{ fulfillment.tracking_url }}',
    hr: '{{ store.name }}: narudžba #{{ order.number }} stiže danas. {{ fulfillment.tracking_url }}',
    sr: '{{ store.name }}: porudžbina #{{ order.number }} stiže danas. {{ fulfillment.tracking_url }}',
  },
  'order.ready_for_pickup': {
    en: '{{ store.name }}: order #{{ order.number }} is ready for pickup.',
    bs: '{{ store.name }}: narudžba #{{ order.number }} je spremna za preuzimanje.',
    hr: '{{ store.name }}: narudžba #{{ order.number }} je spremna za preuzimanje.',
    sr: '{{ store.name }}: porudžbina #{{ order.number }} je spremna za preuzimanje.',
  },
  'stock.back_in_stock': {
    en: '{{ store.name }}: {{ product.name }} is back in stock. {{ product.url }}',
    bs: '{{ store.name }}: {{ product.name }} je ponovo dostupan. {{ product.url }}',
    hr: '{{ store.name }}: {{ product.name }} je ponovno dostupan. {{ product.url }}',
    sr: '{{ store.name }}: {{ product.name }} je ponovo dostupan. {{ product.url }}',
  },
};

const BLOCKS: Record<string, Block> = {
  'account.otp_code': 'code',
  'order.confirmation': 'order',
  'order.bank_transfer_instructions': 'bank',
  'order.bank_transfer_reminder': 'bank',
  'order.payment_received': 'order',
  'order.payment_link': 'order',
  'order.edited': 'order',
  'order.cancelled': 'order',
  'order.fulfillment_shipped': 'fulfillment',
  'order.out_for_delivery': 'fulfillment',
  'order.delivered': 'fulfillment',
  'order.ready_for_pickup': 'pickup',
  'order.refund_issued': 'refund',
  'order.return_approved': 'order',
  'gift_card.delivery': 'gift_card',
  'loyalty.reward_redeemed': 'code',
  'referral.invitation': 'referral_invitation',
  'referral.reward_earned': 'referral_reward',
  'stock.back_in_stock': 'product',
  'staff.new_order': 'staff_order',
  'staff.high_value_order': 'staff_order',
  'staff.payment_failed': 'staff_order',
  'staff.new_return': 'staff_order',
};

const CTA_URLS: Record<string, string> = {
  'account.welcome': '{{ store.url }}',
  'account.email_confirmation': '{{ trigger.token_url }}',
  'account.password_reset': '{{ trigger.token_url }}',
  'account.email_change_requested': '{{ trigger.token_url }}',
  'account.magic_link': '{{ trigger.token_url }}',
  'account.data_export_ready': '{{ trigger.download_url }}',
  'consent.double_opt_in_confirmation': '{{ trigger.confirm_url }}',
  'order.confirmation': '{{ order.status_url }}',
  'order.payment_received': '{{ order.status_url }}',
  'order.payment_failed': '{{ order.payment_url }}',
  'order.payment_link': '{{ order.payment_url }}',
  'order.edited': '{{ order.status_url }}',
  'order.fulfillment_shipped': '{{ fulfillment.tracking_url }}',
  'order.out_for_delivery': '{{ fulfillment.tracking_url }}',
  'order.delivered': '{{ order.status_url }}',
  'order.digital_download': '{{ order.status_url }}',
  'order.invoice_available': '{{ order.status_url }}',
  'gift_card.delivery': '{{ gift_card.redeem_url }}',
  'stock.back_in_stock': '{{ product.url }}',
  'review.request': '{{ order.status_url }}',
  'referral.invitation': '{{ trigger.invite_url }}',
  'staff.new_order': '{{ trigger.admin_url }}',
  'staff.high_value_order': '{{ trigger.admin_url }}',
  'staff.payment_failed': '{{ trigger.admin_url }}',
  'staff.new_return': '{{ trigger.admin_url }}',
  'staff.dispute_opened': '{{ trigger.admin_url }}',
  'staff.integration_error': '{{ trigger.admin_url }}',
  'staff.review_submitted': '{{ trigger.admin_url }}',
  'staff.automation_alert': '{{ trigger.admin_url }}',
};

const P = 'style="margin:0 0 16px"';
const TD = 'style="padding:4px 0"';
const TDR = 'style="padding:4px 0;text-align:right"';

function row(label: string, value: string): string {
  return `<tr><td ${TD}>${label}</td><td ${TDR}>${value}</td></tr>`;
}

function block(kind: Block, l: Record<string, string>): string {
  const money = (expr: string) => `{{ ${expr} | money: order.currency }}`;
  switch (kind) {
    case 'none':
      return '';
    case 'order':
      return [
        `<h2 style="font-size:16px;margin:24px 0 8px">${l['summary'] ?? ''}</h2>`,
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0">',
        `{% for line in order.lines %}<tr><td ${TD}>{{ line.quantity }} × {{ line.product_name }}{% if line.variant_name %} ({{ line.variant_name }}){% endif %}</td><td ${TDR}>${money('line.total')}</td></tr>{% endfor %}`,
        row(l['subtotal'] ?? '', money('order.subtotal')),
        `{% for discount in order.discounts %}${row(`${l['discount'] ?? ''} {{ discount.name }}`, `−${money('discount.amount')}`)}{% endfor %}`,
        row(l['shipping'] ?? '', money('order.shipping_total')),
        row(l['tax'] ?? '', money('order.tax_total')),
        row(`<strong>${l['total'] ?? ''}</strong>`, `<strong>${money('order.total')}</strong>`),
        '</table>',
        `{% if order.shipping_address %}<h2 style="font-size:16px;margin:24px 0 8px">${l['ship_to'] ?? ''}</h2><p ${P}>{{ order.shipping_address.name }}<br>{{ order.shipping_address.line1 }}<br>{{ order.shipping_address.postal_code }} {{ order.shipping_address.city }}<br>{{ order.shipping_address.country }}</p>{% endif %}`,
      ].join('\n');
    case 'fulfillment':
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">{% if fulfillment.carrier %}${row(l['carrier'] ?? '', '{{ fulfillment.carrier }}')}{% endif %}{% if fulfillment.tracking_number %}${row(l['tracking'] ?? '', '{{ fulfillment.tracking_number }}')}{% endif %}</table>`;
    case 'pickup':
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">{% if fulfillment.pickup.location %}${row(l['pickup'] ?? '', '{{ fulfillment.pickup.location }}')}{% endif %}{% if fulfillment.pickup.code %}${row(l['pickup_code'] ?? '', '<strong>{{ fulfillment.pickup.code }}</strong>')}{% endif %}</table>`;
    case 'bank':
      return [
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0">',
        row(l['account'] ?? '', '{{ order.bank_transfer.account_holder }}'),
        row(l['iban'] ?? '', '{{ order.bank_transfer.iban }}'),
        row(l['reference'] ?? '', '{{ order.bank_transfer.reference }}'),
        row(l['amount_due'] ?? '', `<strong>${money('order.balance_due')}</strong>`),
        `{% if order.bank_transfer.due_on %}${row(l['due'] ?? '', '{{ order.bank_transfer.due_on | date }}')}{% endif %}`,
        '</table>',
      ].join('\n');
    case 'refund':
      return `<p ${P}>${l['refunded'] ?? ''}: <strong>${money('refund.amount')}</strong></p>`;
    case 'gift_card':
      return [
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0">',
        row(l['code'] ?? '', '<strong>{{ gift_card.code }}</strong>'),
        row(l['amount'] ?? '', '{{ gift_card.initial_balance | money: gift_card.currency }}'),
        `{% if gift_card.expires_on %}${row(l['expires'] ?? '', '{{ gift_card.expires_on | date }}')}{% endif %}`,
        `{% if gift_card.sender_name %}${row(l['from'] ?? '', '{{ gift_card.sender_name | escape }}')}{% endif %}`,
        '</table>',
        `{% if gift_card.message %}<p ${P}><em>{{ gift_card.message | escape }}</em></p>{% endif %}`,
      ].join('\n');
    case 'referral_reward':
      return `{% if trigger.code %}<p style="margin:0 0 16px;font-size:28px;letter-spacing:4px"><strong>{{ trigger.code }}</strong></p>{% endif %}`;
    case 'referral_invitation':
      return [
        `{% if trigger.message != blank %}<p ${P}><em>{{ trigger.message | escape }}</em></p>{% endif %}`,
        `{% if trigger.reward_type == 'store_credit' %}<p ${P}>${l['welcome_credit'] ?? ''}: <strong>{{ trigger.reward_amount | money: trigger.reward_currency }}</strong></p>{% elsif trigger.reward_type == 'points' %}<p ${P}>${l['welcome_points'] ?? ''}: <strong>{{ trigger.reward_points }}</strong></p>{% elsif trigger.reward_type == 'voucher' %}<p ${P}>${l['welcome_code'] ?? ''}</p>{% endif %}`,
      ].join('\n');
    case 'product':
      return `{% if product.image_url %}<p ${P}><img src="{{ product.image_url }}" alt="{{ product.name }}" width="240"></p>{% endif %}<p ${P}><strong>{{ product.name }}</strong></p>`;
    case 'code':
      return `<p style="margin:0 0 16px;font-size:28px;letter-spacing:4px"><strong>{{ trigger.code }}</strong></p>`;
    case 'staff_order':
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${row(l['order'] ?? '', '#{{ order.number }}')}${row(l['customer'] ?? '', '{{ order.customer_email }}')}${row(l['total'] ?? '', money('order.total'))}</table>`;
    case 'staff_generic':
      return '';
  }
}

function emailHtml(key: string, locale: Locale, entry: NotificationCatalogEntry): string {
  const l = LABELS[locale];
  const copy = COPY[key]?.[locale];
  if (!copy) throw new Error(`no seeded copy for ${key}`);
  const [, heading, intro, cta] = copy;
  const kind = BLOCKS[key] ?? (entry.audience === 'staff' ? 'staff_generic' : 'none');
  const url = CTA_URLS[key];
  const greeting =
    entry.audience === 'customer'
      ? `<p ${P}>${l['hi'] ?? ''}{% if customer.first_name %} {{ customer.first_name }}{% endif %},</p>`
      : '';
  const button =
    cta && url
      ? `{% capture cta_url %}${url}{% endcapture %}{% if cta_url != blank %}<p style="margin:24px 0"><a href="{{ cta_url }}" style="background:#111827;color:#ffffff;padding:12px 20px;border-radius:6px;text-decoration:none;display:inline-block">${cta}</a></p>{% endif %}`
      : '';
  // BR-F19-77: a marketing notification carries the unsubscribe link.
  const unsubscribe =
    entry.messageClass === 'marketing'
      ? `<br><a href="{{ links.unsubscribe_url }}">${l['unsubscribe'] ?? ''}</a>`
      : '';
  const footer =
    entry.audience === 'customer'
      ? `<p style="margin:32px 0 0;font-size:12px;color:#6b7280">{% if store.support_email %}${l['questions'] ?? ''} <a href="mailto:{{ store.support_email }}">{{ store.support_email }}</a>.<br>{% endif %}{{ store.legal_name | default: store.name }}{% if store.address %}, {{ store.address }}{% endif %}${unsubscribe}</p>`
      : '';
  return [
    '<!doctype html>',
    `<html lang="${locale}"><body style="margin:0;padding:24px;font-family:Arial,Helvetica,sans-serif;color:#111827;font-size:14px;line-height:1.5">`,
    '<div style="max-width:600px;margin:0 auto">',
    `<h1 style="font-size:22px;margin:0 0 16px">${heading}</h1>`,
    greeting,
    `<p ${P}>${intro}</p>`,
    block(kind, l),
    button,
    footer,
    '</div></body></html>',
  ]
    .filter((part) => part !== '')
    .join('\n');
}

/** The seeded Content of one notification channel in one locale (§5.18.1). */
function contentFor(
  entry: NotificationCatalogEntry,
  channel: 'email' | 'sms' | 'push',
  locale: Locale,
): Record<string, unknown> {
  const copy = COPY[entry.key]?.[locale];
  if (!copy) throw new Error(`no seeded copy for ${entry.key}`);
  if (channel === 'email') {
    return {
      subject: copy[0],
      preheader: null,
      body: { type: 'code', html: emailHtml(entry.key, locale, entry) },
      text: null,
    };
  }
  if (channel === 'sms') {
    return { body: SMS[entry.key]?.[locale] ?? `{{ store.name }}: ${copy[0]}` };
  }
  return { title: copy[0], body: copy[2] };
}

/** Template channels a notification seeds: email always; SMS and push where the catalog lists them. */
export function seededChannels(entry: NotificationCatalogEntry): ('email' | 'sms' | 'push')[] {
  const out: ('email' | 'sms' | 'push')[] = ['email'];
  if ('sms' in entry.channels) out.push('sms');
  if ('push' in entry.channels) out.push('push');
  return out;
}

/** `{ locale: Content }` of the system template of a notification channel. */
export function seededContents(
  entry: NotificationCatalogEntry,
  channel: 'email' | 'sms' | 'push',
): Record<string, Record<string, unknown>> {
  const contents: Record<string, Record<string, unknown>> = {};
  for (const locale of SEED_LOCALES) contents[locale] = contentFor(entry, channel, locale);
  return contents;
}

/** The English heading, used as the system template's name. */
export function seededName(key: string): string {
  return COPY[key]?.en[1] ?? key;
}

/** Every catalog entry has seeded copy (checked by the tests). */
export const SEEDED_KEYS = NOTIFICATION_CATALOG.map((entry) => entry.key).filter(
  (key) => key in COPY,
);
