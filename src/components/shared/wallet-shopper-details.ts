import type { ShopperAddress, ShopperDetails, WalletShopperDetailsConfiguration } from "../../models/models";

/**
 * Shopper details from the Apple Pay / Google Pay sheet (SD-4052).
 *
 * The merchant chooses what the sheets ask for (`shopperDetails.wallets`). This module turns that into the
 * wallets' request options and reads what the shopper provided back from the authorized event, with Adyen's
 * field names (`shopperEmail`, `telephoneNumber`, `shopperName`, `billingAddress`, `deliveryAddress`): they go
 * to Straumur's /payment as they are, and Straumur forwards them to Adyen.
 *
 * The amount is never touched here: it is fixed when the session is created. The sheets get no shipping
 * options and none of the callbacks that could change the total (Apple Pay onShippingContactSelected /
 * onShippingMethodSelected / onPaymentMethodSelected, Google Pay paymentDataCallbacks) — see
 * AMOUNT_CHANGING_WALLET_OPTIONS, which a test checks are never passed.
 */

/** Wallet options that can change the charged amount. None of them is ever set (tested). */
export const AMOUNT_CHANGING_WALLET_OPTIONS = [
  "onShippingContactSelected",
  "onShippingMethodSelected",
  "onPaymentMethodSelected",
  "shippingMethods",
  "lineItems",
  "paymentDataCallbacks",
  "callbackIntents",
  "shippingOptionRequired",
  "shippingOptionParameters",
  "transactionInfo",
] as const;

export type WalletShopperField = keyof WalletShopperDetailsConfiguration;

const WALLET_FIELDS: readonly WalletShopperField[] = ["email", "phoneNumber", "billingAddress", "shippingAddress"];

/**
 * The fields the sheet must ask for. A sheet has no optional fields, so "optional" asks like "required"; anything
 * else (absent, "hidden", or an unknown value from an untyped caller) does not ask.
 */
export function walletShopperFields(config: WalletShopperDetailsConfiguration | undefined): WalletShopperField[] {
  if (!config || typeof config !== "object") return [];

  return WALLET_FIELDS.filter((field) => config[field] === "optional" || config[field] === "required");
}

type ApplePayContactField = "email" | "phone" | "name" | "postalAddress";

export function applePayContactFields(fields: readonly WalletShopperField[]): {
  requiredBillingContactFields?: ApplePayContactField[];
  requiredShippingContactFields?: ApplePayContactField[];
} {
  const billing = new Set<ApplePayContactField>();
  const shipping = new Set<ApplePayContactField>();

  // Apple Pay returns email and phone only in the shipping contact, whatever else is requested.
  if (fields.includes("email")) shipping.add("email");
  if (fields.includes("phoneNumber")) shipping.add("phone");
  if (fields.includes("billingAddress")) {
    billing.add("postalAddress");
    billing.add("name");
  }
  if (fields.includes("shippingAddress")) {
    shipping.add("postalAddress");
    shipping.add("name");
  }

  return {
    ...(billing.size > 0 && { requiredBillingContactFields: [...billing] }),
    ...(shipping.size > 0 && { requiredShippingContactFields: [...shipping] }),
  };
}

export function googlePayDataRequirements(fields: readonly WalletShopperField[]): {
  emailRequired?: boolean;
  billingAddressRequired?: boolean;
  billingAddressParameters?: { format: "MIN" | "FULL"; phoneNumberRequired: boolean };
  shippingAddressRequired?: boolean;
  shippingAddressParameters?: { phoneNumberRequired: boolean };
} {
  const wantsPhone = fields.includes("phoneNumber");
  const wantsBilling = fields.includes("billingAddress");

  return {
    ...(fields.includes("email") && { emailRequired: true }),
    // Google Pay returns the phone number only with an address; "MIN" is just the name, country and postal code.
    ...((wantsBilling || wantsPhone) && {
      billingAddressRequired: true,
      billingAddressParameters: { format: wantsBilling ? "FULL" : "MIN", phoneNumberRequired: wantsPhone },
    }),
    // Shipping address only: never shippingOptionRequired — shipping options would change the total.
    ...(fields.includes("shippingAddress") && {
      shippingAddressRequired: true,
      shippingAddressParameters: { phoneNumberRequired: false },
    }),
  };
}

function clean(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();

  return trimmed === "" ? undefined : trimmed;
}

type Name = { firstName: string; lastName: string };

function toName(firstName: unknown, lastName: unknown): Name | undefined {
  const first = clean(firstName);
  const last = clean(lastName);
  if (first === undefined && last === undefined) return undefined;

  return { firstName: first ?? "", lastName: last ?? "" };
}

/** Google Pay gives one name: the last word is the last name ("Anna María Jónsdóttir"). */
function splitName(fullName: unknown): Name | undefined {
  const name = clean(fullName)?.replace(/\s+/g, " ");
  if (name === undefined) return undefined;
  const lastSpace = name.lastIndexOf(" ");

  return lastSpace === -1
    ? { firstName: name, lastName: "" }
    : { firstName: name.slice(0, lastSpace), lastName: name.slice(lastSpace + 1) };
}

function toAddress(
  lines: unknown[],
  city: unknown,
  postalCode: unknown,
  stateOrProvince: unknown,
  country: unknown,
  recipient?: Name
): ShopperAddress | undefined {
  const street = lines
    .map(clean)
    .filter((x): x is string => x !== undefined)
    .join(", ");
  const address: ShopperAddress = {
    street: clean(street),
    city: clean(city),
    postalCode: clean(postalCode),
    stateOrProvince: clean(stateOrProvince),
    country: clean(country)?.toUpperCase(),
  };
  const hasLocation = Object.values(address).some((x) => x !== undefined);
  if (!hasLocation) return undefined;

  if (recipient) {
    address.firstName = recipient.firstName;
    address.lastName = recipient.lastName;
  }

  return Object.fromEntries(Object.entries(address).filter(([, value]) => value !== undefined)) as ShopperAddress;
}

function pick(details: ShopperDetails, fields: readonly WalletShopperField[]): ShopperDetails | undefined {
  const result: ShopperDetails = {
    ...(fields.includes("email") && details.shopperEmail && { shopperEmail: details.shopperEmail }),
    ...(fields.includes("phoneNumber") && details.telephoneNumber && { telephoneNumber: details.telephoneNumber }),
    ...(fields.includes("billingAddress") && details.shopperName && { shopperName: details.shopperName }),
    ...(fields.includes("billingAddress") && details.billingAddress && { billingAddress: details.billingAddress }),
    ...(fields.includes("shippingAddress") && details.deliveryAddress && { deliveryAddress: details.deliveryAddress }),
  };

  return Object.keys(result).length > 0 ? result : undefined;
}

/** Minimal view of ApplePayJS.ApplePayPaymentContact: only what we read. */
type ApplePayContact = {
  emailAddress?: string;
  phoneNumber?: string;
  givenName?: string;
  familyName?: string;
  addressLines?: string[];
  locality?: string;
  postalCode?: string;
  administrativeArea?: string;
  countryCode?: string;
};

function fromApplePayContact(contact: ApplePayContact | undefined, withRecipient: boolean): ShopperAddress | undefined {
  if (!contact) return undefined;

  return toAddress(
    contact.addressLines ?? [],
    contact.locality,
    contact.postalCode,
    contact.administrativeArea,
    contact.countryCode,
    withRecipient ? toName(contact.givenName, contact.familyName) : undefined
  );
}

/** Reads the asked-for details from Adyen's Apple Pay `onAuthorized` event (`authorizedEvent`). */
export function readApplePayShopperDetails(
  authorizedEvent: unknown,
  fields: readonly WalletShopperField[]
): ShopperDetails | undefined {
  const payment = (
    authorizedEvent as { payment?: { billingContact?: ApplePayContact; shippingContact?: ApplePayContact } }
  )?.payment;
  const billing = payment?.billingContact;
  const shipping = payment?.shippingContact;

  return pick(
    {
      shopperEmail: clean(shipping?.emailAddress) ?? clean(billing?.emailAddress),
      telephoneNumber: clean(shipping?.phoneNumber) ?? clean(billing?.phoneNumber),
      shopperName: toName(billing?.givenName, billing?.familyName),
      billingAddress: fromApplePayContact(billing, false),
      deliveryAddress: fromApplePayContact(shipping, true),
    },
    fields
  );
}

/** Minimal view of google.payments.api.Address: only what we read. */
type GooglePayAddress = {
  name?: string;
  address1?: string;
  address2?: string;
  address3?: string;
  locality?: string;
  administrativeArea?: string;
  postalCode?: string;
  countryCode?: string;
  phoneNumber?: string;
};

function fromGooglePayAddress(
  address: GooglePayAddress | undefined,
  withRecipient: boolean
): ShopperAddress | undefined {
  if (!address) return undefined;

  return toAddress(
    [address.address1, address.address2, address.address3],
    address.locality,
    address.postalCode,
    address.administrativeArea,
    address.countryCode,
    withRecipient ? splitName(address.name) : undefined
  );
}

/** Reads the asked-for details from Adyen's Google Pay `onAuthorized` event (`authorizedEvent`: PaymentData). */
export function readGooglePayShopperDetails(
  authorizedEvent: unknown,
  fields: readonly WalletShopperField[]
): ShopperDetails | undefined {
  const paymentData = authorizedEvent as
    | {
        email?: string;
        shippingAddress?: GooglePayAddress;
        paymentMethodData?: { info?: { billingAddress?: GooglePayAddress } };
      }
    | undefined;
  const billing = paymentData?.paymentMethodData?.info?.billingAddress;
  const shipping = paymentData?.shippingAddress;

  return pick(
    {
      shopperEmail: clean(paymentData?.email),
      telephoneNumber: clean(billing?.phoneNumber) ?? clean(shipping?.phoneNumber),
      shopperName: splitName(billing?.name),
      // A "MIN" billing address (asked for only to get the phone number) is not passed on: pick() keeps the
      // billing address and name only when the billing address was asked for.
      billingAddress: fromGooglePayAddress(billing, false),
      deliveryAddress: fromGooglePayAddress(shipping, true),
    },
    fields
  );
}
