/**
 * 店に並んでいる商品の一覧。新しい商品はここに足す（scripts/new-product.ts が足し方を案内する）。
 */
import type { Product } from "@/lib/shop/types";
import { mintCheck } from "./mint-check/product";
import { x402SellerCheck } from "./x402-seller-check/product";
import { tokenizedStockCheck } from "./tokenized-stock-check/product";
import { hyperliquidFundingRadar } from "./hyperliquid-funding-radar/product";
import { baseTokenCheck } from "./base-token-check/product";
import { japanIpoFacts } from "./japan-ipo-facts/product";
import { japanLargeHoldingWatch } from "./japan-large-holding-watch/product";
import { japanTenderOfferWatch } from "./japan-tender-offer-watch/product";
import { japanShareBuybackWatch } from "./japan-share-buyback-watch/product";
import { japanCorporateEventWatch } from "./japan-corporate-event-watch/product";
import { japanCompanyFinancials } from "./japan-company-financials/product";
import { japanEquityOfferingWatch } from "./japan-equity-offering-watch/product";
import { japanCompanyDossier } from "./japan-company-dossier/product";
import { japanShareholderMap } from "./japan-shareholder-map/product";
import { japanFilingFeed } from "./japan-filing-feed/product";
import { japanStockScreener } from "./japan-stock-screener/product";
import { usIpoPipeline } from "./us-ipo-pipeline/product";

import { baseTokenWatch } from "./base-token-watch/product";
import { baseUsdcReconcile } from "./base-usdc-reconcile/product";

export const PRODUCTS: Product[] = [mintCheck, x402SellerCheck, tokenizedStockCheck, hyperliquidFundingRadar, baseTokenCheck, japanIpoFacts, japanLargeHoldingWatch, japanTenderOfferWatch, japanShareBuybackWatch, japanCorporateEventWatch, japanCompanyFinancials, japanEquityOfferingWatch, japanCompanyDossier, japanShareholderMap, japanFilingFeed, japanStockScreener, usIpoPipeline, baseTokenWatch, baseUsdcReconcile];

export function findProduct(slug: string): Product | undefined {
  return PRODUCTS.find(p => p.slug === slug);
}
