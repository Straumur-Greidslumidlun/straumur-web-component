import { describe, it, expect } from "vitest";
import {
  applePayContactFields,
  googlePayDataRequirements,
  readApplePayShopperDetails,
  readGooglePayShopperDetails,
  walletShopperFields,
  WalletShopperField,
} from "../src/components/shared/wallet-shopper-details";

const ALL: WalletShopperField[] = ["email", "phoneNumber", "billingAddress", "shippingAddress"];

const appleEvent = {
  payment: {
    billingContact: {
      givenName: "Jón",
      familyName: "Jónsson",
      addressLines: ["Laugavegur 1", " ", "3. hæð"],
      locality: "Reykjavík",
      postalCode: "101",
      countryCode: "is",
    },
    shippingContact: {
      emailAddress: "shopper@example.com",
      phoneNumber: "+3545551234",
      givenName: "Anna",
      familyName: "Sig",
      addressLines: ["Hamraborg 1"],
      locality: "Kópavogur",
      postalCode: "200",
      countryCode: "IS",
    },
  },
};

const googlePaymentData = {
  email: "shopper@example.com",
  paymentMethodData: {
    info: {
      billingAddress: {
        name: "Anna María  Jónsdóttir",
        address1: "Laugavegur 1",
        address2: "",
        locality: "Reykjavík",
        postalCode: "101",
        countryCode: "IS",
        phoneNumber: "+3545551234",
      },
    },
  },
  shippingAddress: { name: "Cher", address1: "Hamraborg 1", locality: "Kópavogur", countryCode: "is" },
};

describe("walletShopperFields", () => {
  it("asks for optional and required fields, in a fixed order", () => {
    expect(walletShopperFields({ shippingAddress: "optional", email: "required", phoneNumber: "hidden" })).toEqual([
      "email",
      "shippingAddress",
    ]);
  });

  it("asks nothing when not set, or for unknown values from an untyped caller", () => {
    expect(walletShopperFields(undefined)).toEqual([]);
    expect(walletShopperFields({ email: "yes" } as never)).toEqual([]);
    expect(walletShopperFields("email" as never)).toEqual([]);
  });
});

describe("applePayContactFields", () => {
  it("asks for nothing when no field is asked for", () => {
    expect(applePayContactFields([])).toEqual({});
  });

  it("asks email and phone in the shipping contact, where Apple Pay returns them", () => {
    expect(applePayContactFields(["email", "phoneNumber"])).toEqual({
      requiredShippingContactFields: ["email", "phone"],
    });
  });

  it("asks the name with each address", () => {
    expect(applePayContactFields(ALL)).toEqual({
      requiredBillingContactFields: ["postalAddress", "name"],
      requiredShippingContactFields: ["email", "phone", "postalAddress", "name"],
    });
  });
});

describe("googlePayDataRequirements", () => {
  it("asks for nothing when no field is asked for", () => {
    expect(googlePayDataRequirements([])).toEqual({});
  });

  it("asks a minimal billing address for the phone number alone", () => {
    expect(googlePayDataRequirements(["phoneNumber"])).toEqual({
      billingAddressRequired: true,
      billingAddressParameters: { format: "MIN", phoneNumberRequired: true },
    });
  });

  it("asks the full billing address, email and a shipping address without shipping options", () => {
    const result = googlePayDataRequirements(ALL);

    expect(result).toEqual({
      emailRequired: true,
      billingAddressRequired: true,
      billingAddressParameters: { format: "FULL", phoneNumberRequired: true },
      shippingAddressRequired: true,
      shippingAddressParameters: { phoneNumberRequired: false },
    });
    expect(result).not.toHaveProperty("shippingOptionRequired");
  });
});

describe("readApplePayShopperDetails", () => {
  it("reads every asked-for field with Adyen's names", () => {
    expect(readApplePayShopperDetails(appleEvent, ALL)).toEqual({
      shopperEmail: "shopper@example.com",
      telephoneNumber: "+3545551234",
      shopperName: { firstName: "Jón", lastName: "Jónsson" },
      billingAddress: { street: "Laugavegur 1, 3. hæð", city: "Reykjavík", postalCode: "101", country: "IS" },
      deliveryAddress: {
        street: "Hamraborg 1",
        city: "Kópavogur",
        postalCode: "200",
        country: "IS",
        firstName: "Anna",
        lastName: "Sig",
      },
    });
  });

  it("returns only what was asked for", () => {
    expect(readApplePayShopperDetails(appleEvent, ["phoneNumber"])).toEqual({ telephoneNumber: "+3545551234" });
  });

  it("returns undefined when the event carries nothing asked for", () => {
    expect(readApplePayShopperDetails({ payment: {} }, ALL)).toBeUndefined();
    expect(readApplePayShopperDetails(undefined, ALL)).toBeUndefined();
  });

  it("leaves out a contact that has a name but no address", () => {
    const event = { payment: { shippingContact: { givenName: "Anna", emailAddress: "a@example.com" } } };

    expect(readApplePayShopperDetails(event, ALL)).toEqual({ shopperEmail: "a@example.com" });
  });
});

describe("readGooglePayShopperDetails", () => {
  it("reads every asked-for field with Adyen's names, splitting the name at its last word", () => {
    expect(readGooglePayShopperDetails(googlePaymentData, ALL)).toEqual({
      shopperEmail: "shopper@example.com",
      telephoneNumber: "+3545551234",
      shopperName: { firstName: "Anna María", lastName: "Jónsdóttir" },
      billingAddress: { street: "Laugavegur 1", city: "Reykjavík", postalCode: "101", country: "IS" },
      deliveryAddress: { street: "Hamraborg 1", city: "Kópavogur", country: "IS", firstName: "Cher", lastName: "" },
    });
  });

  it("does not pass on the minimal billing address asked for only to get the phone number", () => {
    expect(readGooglePayShopperDetails(googlePaymentData, ["phoneNumber"])).toEqual({
      telephoneNumber: "+3545551234",
    });
  });

  it("returns undefined when the payment data carries nothing asked for", () => {
    expect(readGooglePayShopperDetails({}, ALL)).toBeUndefined();
  });
});
