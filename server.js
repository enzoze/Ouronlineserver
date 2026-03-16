const express = require("express");
const cors = require("cors");
const axios = require("axios");
const fs = require("fs");
const path = require("path");
const soap = require("soap");
const csv = require("csv-parser");
const cron = require("node-cron");

const app = express();
app.use(cors());
app.use(express.json({ limit: "5000mb" }));
app.use(express.static("public"));

/*************************************************
 * CONFIG — USE YOUR MAIN STORE ONLY
 *************************************************/
const SHOP = "syixnb-cs.myshopify.com";
const ADMIN_API_TOKEN = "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";
const API_VERSION = "2025-10";

/*************************************************
 * SANMAR CONFIG
 *************************************************/
const SANMAR_WSDL = "https://ws.sanmar.com:8080/SanMarWebService/SanMarProductInfoServicePort?wsdl";
const SANMAR_USERNAME = "tshirtsource";
const SANMAR_PASSWORD = "H@SBnp9hk$xF";
const SANMAR_CUSTOMER_NUMBER = "249616";

// Example categories to fetch
const SANMAR_CATEGORIES = ["Caps", "T-Shirts", "Bags", "Sweatshirts"];

/*************************************************
 * NORMALIZE STYLE / SKU
 *************************************************/
function normalizeStyle(value) {
  if (!value) return "";
  return String(value)
    .trim()
    .replace(/\s+/g, "")
    .replace(/-/g, "")
    .toUpperCase();
}

/*************************************************
 * CHUNK ARRAY (Shopify 250 variant limit)
 *************************************************/
function chunkArray(array, size) {
  const chunks = [];
  for (let i = 0; i < array.length; i += size) {
    chunks.push(array.slice(i, i + size));
  }
  return chunks;
}

/*************************************************
 * HEALTH CHECK
 *************************************************/
app.get("/", (req, res) => {
  res.send("FPD Draft Order Server is RUNNING 🚀");
});

app.get("/check-token", async (req, res) => {
  try {
    const r = await axios.get(`https://${SHOP}/admin/api/${API_VERSION}/shop.json`, {
      headers: { "X-Shopify-Access-Token": ADMIN_API_TOKEN },
    });
    res.json({ success: true, shop: r.data.shop.name });
  } catch (e) {
    res.status(401).json({ error: "Token invalid", details: e.response?.data || e.message });
  }
});

/*************************************************
 * CREATE SHOPIFY PRODUCT
 *************************************************/
async function createShopifyProduct(title, description, images = [], variants = []) {
  try {
    const response = await axios.post(
      `https://${SHOP}/admin/api/${API_VERSION}/products.json`,
      {
        product: {
          title,
          body_html: description || "",
          vendor: "Sanmar",
          product_type: "T-Shirts",
          images,
          variants,
        },
      },
      {
        headers: {
          "X-Shopify-Access-Token": ADMIN_API_TOKEN,
          "Content-Type": "application/json",
        },
      }
    );
    return response.data.product;
  } catch (error) {
    console.error("Error creating Shopify product:", error.response?.data || error.message);
    throw error;
  }
}

/*************************************************
 * EXISTING SANMAR SYNC CAPS ROUTE (UNCHANGED)
 *************************************************/
app.get("/sync-caps", async (req, res) => {
  try {
    console.log("🚀 Starting SanMar Caps import...");

    const client = await soap.createClientAsync(SANMAR_WSDL);
    client.setSecurity(new soap.BasicAuthSecurity(SANMAR_USERNAME, SANMAR_PASSWORD));

    const args = {
      arg0: { category: "Caps" },
      arg1: {
        sanMarCustomerNumber: SANMAR_CUSTOMER_NUMBER,
        sanMarUserName: SANMAR_USERNAME,
        sanMarUserPassword: SANMAR_PASSWORD,
      },
    };

    const [result] = await client.getProductInfoByCategoryAsync(args);
    const list = result.return?.listResponse || [];
    console.log(`Total Caps fetched from SanMar: ${list.length}`);

    let importedProducts = [];

    for (const item of list) {
      try {
        const basic = item.productBasicInfo;
        const images = item.productImageInfo || {};
        const priceInfo = item.productPriceInfo || {};

        const title = basic?.productTitle || "Unnamed Cap";
        const description = `
          Brand: ${basic?.brandName || ""}
          SKU: ${basic?.inventoryKey || ""}
          Color: ${basic?.color || ""}
          Size: ${basic?.size || ""}
          Description: ${basic?.productDescription || ""}
          Price: $${priceInfo?.piecePrice || "0"}
        `;

        const shopifyImages = [];
        if (images.frontModel) shopifyImages.push({ src: images.frontModel });
        if (images.backModel) shopifyImages.push({ src: images.backModel });
        if (images.sideModel) shopifyImages.push({ src: images.sideModel });
        if (images.frontFlat) shopifyImages.push({ src: images.frontFlat });
        if (images.backFlat) shopifyImages.push({ src: images.backFlat });

        const shopifyProduct = await createShopifyProduct(title, description, shopifyImages);

        importedProducts.push({
          sanmarId: basic?.inventoryKey,
          shopifyId: shopifyProduct.id,
          title,
          color: basic?.color,
          price: priceInfo?.piecePrice,
          images: shopifyImages.map(i => i.src),
        });
      } catch (itemError) {
        console.error("Error processing cap item:", itemError.message);
      }
    }

    res.json({
      success: true,
      message: `Imported ${importedProducts.length} Caps`,
      productsImported: importedProducts.length,
      sample: importedProducts.slice(0, 5),
    });
  } catch (err) {
    console.error("❌ SanMar Caps import error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

/*************************************************
 * SYNC SANMAR T-SHIRTS — FULLY ROBUST
 *************************************************/
app.get("/sync-tshirts", async (req, res) => {
  try {
    console.log("🚀 Starting SanMar T-Shirts import...");

    const client = await soap.createClientAsync(SANMAR_WSDL);
    client.setSecurity(new soap.BasicAuthSecurity(SANMAR_USERNAME, SANMAR_PASSWORD));

    const args = {
      arg0: { category: "T-Shirts" },
      arg1: {
        sanMarCustomerNumber: SANMAR_CUSTOMER_NUMBER,
        sanMarUserName: SANMAR_USERNAME,
        sanMarUserPassword: SANMAR_PASSWORD,
      },
    };

    const [result] = await client.getProductInfoByCategoryAsync(args);
    const list = result.return?.listResponse || [];
    console.log(`Total T-Shirts fetched from SanMar: ${list.length}`);

    let importedProducts = [];

    for (const item of list) {
      try {
        const basic = item.productBasicInfo;
        const images = item.productImageInfo || {};
        const priceInfo = item.productPriceInfo || {};
        const variantsInfo = item.productVariantInfo || [];

        const title = basic?.productTitle || "Unnamed T-Shirt";
        const description = `
          Brand: ${basic?.brandName || ""}
          SKU: ${basic?.inventoryKey || ""}
          Description: ${basic?.productDescription || ""}
        `;

        // Prepare Shopify images
        const shopifyImages = [];
        if (images.frontModel) shopifyImages.push({ src: images.frontModel });
        if (images.backModel) shopifyImages.push({ src: images.backModel });
        if (images.sideModel) shopifyImages.push({ src: images.sideModel });
        if (images.frontFlat) shopifyImages.push({ src: images.frontFlat });
        if (images.backFlat) shopifyImages.push({ src: images.backFlat });

        // Prepare variants for Shopify
        let shopifyVariants = variantsInfo.length
          ? variantsInfo.map(v => ({
              option1: v.size || "One Size",
              option2: v.color || basic?.color || "Default",
              price: v.price || priceInfo?.piecePrice || "0",
              sku: v.sku || basic?.inventoryKey,
              inventory_quantity: v.inventory || 0,
            }))
          : [
              {
                option1: basic?.size || "One Size",
                option2: basic?.color || "Default",
                price: priceInfo?.piecePrice || "0",
                sku: basic?.inventoryKey,
                inventory_quantity: priceInfo?.availableQty || 0,
              },
            ];

        const shopifyProduct = await createShopifyProduct(title, description, shopifyImages, shopifyVariants);

        importedProducts.push({
          sanmarId: basic?.inventoryKey,
          shopifyId: shopifyProduct.id,
          title,
          price: priceInfo?.piecePrice,
          colors: variantsInfo.map(v => v.color).filter(Boolean),
          sizes: variantsInfo.map(v => v.size).filter(Boolean),
          images: shopifyImages.map(i => i.src),
        });
      } catch (itemError) {
        console.error("Error processing T-Shirt item:", itemError.message);
      }
    }

    res.json({
      success: true,  
      message: `Imported ${importedProducts.length} T-Shirts`,
      productsImported: importedProducts.length,
      sample: importedProducts.slice(0, 5),
    });
  } catch (err) {
    console.error("❌ SanMar T-Shirts import error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

/*************************************************
 * RESOLVE SKU DETAILS
 *************************************************/
app.get("/resolve-sku-details/:sku", async (req, res) => {
  try {
    const { sku } = req.params;
    console.log(`🚀 Fetching SanMar product for SKU: ${sku}`);

    const client = await soap.createClientAsync(SANMAR_WSDL);
    client.setSecurity(new soap.BasicAuthSecurity(SANMAR_USERNAME, SANMAR_PASSWORD));

    const argsDetails = {
      arg0: {
        style: sku,
        color: "",
        size: "",
      },
      arg1: {
        sanMarCustomerNumber: SANMAR_CUSTOMER_NUMBER,
        sanMarUserName: SANMAR_USERNAME,
        sanMarUserPassword: SANMAR_PASSWORD,
      },
    };

    const [resultDetails] = await client.getProductInfoByStyleColorSizeAsync(argsDetails);
    const productDetails = resultDetails.return?.listResponse || [];

    if (!productDetails.length) {
      return res.json({ success: false, error: "Product not found on SanMar" });
    }

    res.json({
      success: true,
      style: sku,
      fullProductDetails: productDetails,
    });
  } catch (err) {
    console.error("❌ Error fetching SKU details:", err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

/*************************************************
 * FETCH ALL PRODUCT VARIANTS
 *************************************************/
app.get("/product/:id/variants", async (req, res) => {
  try {
    const productId = req.params.id;
    let variants = [];
    let hasNextPage = true;
    let afterCursor = null;

    while (hasNextPage) {
      const query = `
        query ($id: ID!, $after: String) {
          product(id: $id) {
            id
            title
            variants(first: 250, after: $after) {
              pageInfo { hasNextPage, endCursor }
              edges {
                node {
                  id
                  title
                  sku
                  availableForSale
                  price
                  image { id src altText }
                  selectedOptions { name value }
                }
              }
            }
          }
        }
      `;

      const variables = {
        id: `gid://shopify/Product/${productId}`,
        after: afterCursor,
      };

      const response = await axios.post(
        `https://${SHOP}/admin/api/${API_VERSION}/graphql.json`,
        { query, variables },
        { headers: { "X-Shopify-Access-Token": ADMIN_API_TOKEN } }
      );

      if (!response.data?.data?.product) {
        return res.status(404).json({ error: "Product not found or no variants returned" });
      }

      const data = response.data.data.product.variants;
      variants.push(...data.edges.map(e => e.node));

      hasNextPage = data.pageInfo.hasNextPage;
      afterCursor = data.pageInfo.endCursor;
    }

    res.json({ variants });
  } catch (err) {
    console.error("❌ Fetch variants error:", err.response?.data || err.message);
    res.status(500).json({ error: "Could not fetch variants" });
  }
});

/*************************************************
 * READ STYLES CSV
 *************************************************/
function readStylesCSV(filePath) {
  return new Promise((resolve, reject) => {
    const styles = [];

    fs.createReadStream(filePath)
      .pipe(csv())
      .on("data", (row) => {
        const raw =
          row.style ||
          row.Style ||
          row.SKU ||
          row.sku ||
          Object.values(row)[0];

        const normalized = normalizeStyle(raw);

        if (normalized) styles.push(normalized);
      })
      .on("end", () => resolve(styles))
      .on("error", (err) => reject(err));
  });
}

/*************************************************
 * HELPER — FETCH ALL PRODUCTS IN CATEGORY
 *************************************************/
async function fetchSanMarByCategory(category) {
  const client = await soap.createClientAsync(SANMAR_WSDL);
  client.setSecurity(new soap.BasicAuthSecurity(SANMAR_USERNAME, SANMAR_PASSWORD));

  const args = {
    arg0: { category },
    arg1: {
      sanMarCustomerNumber: SANMAR_CUSTOMER_NUMBER,
      sanMarUserName: SANMAR_USERNAME,
      sanMarUserPassword: SANMAR_PASSWORD,
    },
  };

  const [result] = await client.getProductInfoByCategoryAsync(args);
  return result.return?.listResponse || [];
}

/*************************************************
 * CREATE DRAFT ORDER WITH GRAPHQL + priceOverride
 *************************************************/
app.post("/draft-order", async (req, res) => {
  try {
    console.log("📥 Incoming payload:", req.body);

    const { variants, totalPrice, previewImage } = req.body;

    if (!variants || !Array.isArray(variants) || !variants.length)
      return res.status(400).json({ error: "Missing variants array" });

    let previewUrl = null;

    if (previewImage) {
      const previewsDir = path.join(__dirname, "public", "previews");

      if (!fs.existsSync(previewsDir))
        fs.mkdirSync(previewsDir, { recursive: true });

      const timestamp = Date.now();
      const filename = `preview_${timestamp}.png`;
      const filepath = path.join(previewsDir, filename);

      fs.writeFileSync(
        filepath,
        Buffer.from(previewImage.replace(/^data:image\/png;base64,/, ""), "base64")
      );

      previewUrl = `http://localhost:3000/previews/${filename}`;
      console.log("✅ Preview image saved:", previewUrl);
    }

    const lineItems = variants.map(v => {
      const variantId = `gid://shopify/ProductVariant/${v.id}`;
      const quantity = v.quantity || 1;

      const priceOverride = {
        amount: v.custom_price || "0",
        currencyCode: "USD",
      };

      return {
        variantId,
        quantity,
        priceOverride,
        customAttributes: (v.customAttributes || []).map(attr => ({
          key: attr.key,
          value: attr.value,
        })),
      };
    });

    const mutation = `
      mutation draftOrderCreate($input: DraftOrderInput!) {
        draftOrderCreate(input: $input) {
          draftOrder {
            id
            invoiceUrl
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    const variables = {
      input: {
        lineItems,
        note: `FPD Bulk Order\nFull Preview: ${previewUrl || "N/A"}`,
        useCustomerDefaultAddress: true,
      },
    };

    const response = await axios.post(
      `https://${SHOP}/admin/api/${API_VERSION}/graphql.json`,
      { query: mutation, variables },
      {
        headers: {
          "X-Shopify-Access-Token": ADMIN_API_TOKEN,
          "Content-Type": "application/json",
        },
      }
    );

    const errors = response.data.data?.draftOrderCreate?.userErrors;
    if (errors && errors.length) {
      return res.status(400).json({ error: "GraphQL userErrors", details: errors });
    }

    const draftOrder = response.data.data?.draftOrderCreate?.draftOrder;

    res.json({
      success: true,
      draftOrderId: draftOrder?.id,
      invoiceUrl: draftOrder?.invoiceUrl,
      previewUrl,
    });
  } catch (err) {
    console.error("❌ Draft order error:", err.response?.data || err.message);
    res.status(500).json({ 
      error: "Server error creating draft order", 
      details: err.response?.data || err.message 
    });
  }
});

/*************************************************
 * IMPORT BY STYLE CSV — WORKING VERSION WITH IMAGES LINKED TO VARIANTS
 *************************************************/
/*************************************************
 * IMPORT BY STYLE CSV — WORKING VERSION WITH IMAGES LINKED TO VARIANTS
 *************************************************/
async function importByStyleCSV() {
  const randomInventory = () =>
    Math.floor(Math.random() * (10000 - 1000 + 1)) + 1000;

  const csvPath = path.join(__dirname, "AllMatched_style_only.csv");
  const styles = await readStylesCSV(csvPath);

  console.log("🚀 Loaded styles:", styles.length);

  const client = await soap.createClientAsync(SANMAR_WSDL);
  client.setSecurity(new soap.BasicAuthSecurity(SANMAR_USERNAME, SANMAR_PASSWORD));

  const importedProducts = [];

  for (const style of styles) {
    try {
      console.log(`\n📥 Fetching style: ${style}`);

      const args = {
        arg0: { style, color: "", size: "" },
        arg1: {
          sanMarCustomerNumber: SANMAR_CUSTOMER_NUMBER,
          sanMarUserName: SANMAR_USERNAME,
          sanMarUserPassword: SANMAR_PASSWORD
        }
      };

      const [result] = await client.getProductInfoByStyleColorSizeAsync(args);
      const products = result.return?.listResponse || [];

      if (!products.length) {
        console.log(`❌ Style empty: ${style}`);
        continue;
      }

      const first = products[0];
      
      // Extract clean title without style ID or SKU
      let title = first.productBasicInfo?.productTitle || style;
      // Remove any style numbers, SKUs, or IDs from title if present
      title = title.replace(/\s*[#]?\s*\d+[-]?\d*\s*$/g, '').trim();
      
      const description = `
Brand: ${first.productBasicInfo?.brandName || ""}
Style: ${style}
${first.productBasicInfo?.productDescription || ""}
`;
      const category = first.productBasicInfo?.categoryName || "Apparel";

      // Define printing methods
      const printingMethods = ["Printing", "Embroidery"];

      // Build variants and collect images per color
      const variantsMap = new Map();
      const colorImages = new Map();
      const colorFrontModel = new Map(); // Store frontModel image per color

      // First, collect all unique colors and their images
      for (const item of products) {
        const basic = item.productBasicInfo || {};
        const priceInfo = item.productPriceInfo || {};
        const variantInfo = item.productVariantInfo || [];
        const imgs = item.productImageInfo || {};

        const color = basic.color || "Default";

        // Debug: Log what images are available for this color
        console.log(`   Color: ${color} - FrontModel: ${imgs.frontModel ? 'Yes' : 'No'}, FrontFlat: ${imgs.frontFlat ? 'Yes' : 'No'}`);

        // Store frontModel image - THIS IS THE KEY FIX
        // We need to ensure we capture frontModel for EVERY color
        if (imgs.frontModel) {
          if (!colorFrontModel.has(color)) {
            colorFrontModel.set(color, imgs.frontModel);
            console.log(`   ✅ Stored frontModel for color: ${color}`);
          }
        } else {
          console.log(`   ⚠️ No frontModel for color: ${color}`);
          // If no frontModel, try to use any available image as fallback
          const fallbackImage = imgs.frontFlat || imgs.backModel || imgs.sideModel || imgs.backFlat;
          if (fallbackImage && !colorFrontModel.has(color)) {
            colorFrontModel.set(color, fallbackImage);
            console.log(`   ⚠️ Using fallback image for color: ${color}`);
          }
        }

        // Collect ALL images per color (for variant images)
        const imageList = [imgs.frontModel, imgs.backModel, imgs.sideModel, imgs.frontFlat, imgs.backFlat].filter(Boolean);
        if (!colorImages.has(color)) colorImages.set(color, []);
        for (const img of imageList) {
          if (!colorImages.get(color).includes(img)) colorImages.get(color).push(img);
        }

        // Add main product as variant if no variants exist
        if (!variantInfo.length) {
          const size = basic.sizeDescription || basic.size || "One Size";
          
          // Create variants for each printing method
          for (const method of printingMethods) {
            const key = `${color}-${size}-${method}`;
            if (!variantsMap.has(key)) {
              let qty = basic.inventoryQuantity || priceInfo.availableQty;
              if (!qty) qty = randomInventory();

              variantsMap.set(key, {
                option1: color,
                option2: size,
                option3: method,
                price: (priceInfo.piecePrice || 0).toString(),
                sku: basic.inventoryKey ? `${basic.inventoryKey}-${method}` : `${style}-${color}-${size}-${method}`,
                inventory_management: "shopify",
                inventory_quantity: qty,
                inventory_policy: "continue"
              });
            }
          }
        }

        // Add explicit variants
        for (const v of variantInfo) {
          const size = v.sizeDescription || v.size || "One Size";
          const vColor = v.color || color;
          
          // Create variants for each printing method
          for (const method of printingMethods) {
            const key = `${vColor}-${size}-${method}`;
            if (!variantsMap.has(key)) {
              let qty = v.inventoryQuantity || basic.inventoryQuantity || priceInfo.availableQty;
              if (!qty) qty = randomInventory();

              variantsMap.set(key, {
                option1: vColor,
                option2: size,
                option3: method,
                price: (v.price || priceInfo.piecePrice || 0).toString(),
                sku: v.sku ? `${v.sku}-${method}` : `${style}-${vColor}-${size}-${method}`,
                inventory_management: "shopify",
                inventory_quantity: qty,
                inventory_policy: "continue"
              });
            }
          }
        }
      }

      // Debug: Show what we collected
      console.log(`📸 Colors with frontModel:`, Array.from(colorFrontModel.keys()));
      console.log(`📸 Colors with any images:`, Array.from(colorImages.keys()));

      const variants = Array.from(variantsMap.values());
      console.log(`📦 Created ${variants.length} variants (${variants.length / printingMethods.length} per printing method)`);

      // Step 1: Create product without images with 3 options
      const productRes = await axios.post(
        `https://${SHOP}/admin/api/${API_VERSION}/products.json`,
        { 
          product: { 
            title, 
            body_html: description, 
            vendor: "SanMar", 
            product_type: category, 
            options: [
              { name: "Color" }, 
              { name: "Size" },
              { name: "Printing Method" }
            ], 
            variants 
          } 
        },
        { headers: { "X-Shopify-Access-Token": ADMIN_API_TOKEN } }
      );

      console.log(`✅ Created product: ${title} → ID: ${productRes.data.product.id}`);

      // Step 2: Wait for variants to be fully created
      await new Promise(resolve => setTimeout(resolve, 2000));

      // Step 3: Fetch the product to get all variant IDs
      const productFullRes = await axios.get(
        `https://${SHOP}/admin/api/${API_VERSION}/products/${productRes.data.product.id}.json`,
        { headers: { "X-Shopify-Access-Token": ADMIN_API_TOKEN } }
      );

      const productFull = productFullRes.data.product;

      // Step 4: Map variant IDs by color (case-insensitive) - now including all printing method variants
      const colorVariantMap = {};
      for (const v of productFull.variants) {
        const colorKey = v.option1.trim();
        const colorKeyLower = colorKey.toLowerCase();
        if (!colorVariantMap[colorKeyLower]) {
          colorVariantMap[colorKeyLower] = {
            originalName: colorKey,
            ids: []
          };
        }
        colorVariantMap[colorKeyLower].ids.push(v.id);
      }

      console.log("📋 Colors found in variants:", Object.keys(colorVariantMap));

      // Step 5: Upload MAIN PRODUCT IMAGES (frontModel for each color) first
      let mainImagesAttached = 0;
      for (const [colorRaw, frontModelSrc] of colorFrontModel.entries()) {
        const colorKeyLower = colorRaw.toLowerCase();
        
        // Try to find matching variant color
        let matchedColorKey = null;
        for (const variantColor of Object.keys(colorVariantMap)) {
          if (variantColor.includes(colorKeyLower) || colorKeyLower.includes(variantColor)) {
            matchedColorKey = variantColor;
            break;
          }
        }

        if (!matchedColorKey || !colorVariantMap[matchedColorKey]) {
          console.log(`⚠️ No variants found for color: ${colorRaw}, skipping main image`);
          continue;
        }

        const variantIds = colorVariantMap[matchedColorKey].ids;
        
        try {
          // Upload frontModel as main image for this color's variants
          const imgRes = await axios.post(
            `https://${SHOP}/admin/api/${API_VERSION}/products/${productFull.id}/images.json`,
            { 
              image: { 
                src: frontModelSrc, 
                variant_ids: variantIds 
              } 
            },
            { headers: { "X-Shopify-Access-Token": ADMIN_API_TOKEN } }
          );
          console.log(`   ✅ Main image (frontModel) attached for color: ${colorRaw} (linked to ${variantIds.length} variants)`);
          mainImagesAttached++;
          
          // Small delay between image uploads
          await new Promise(resolve => setTimeout(resolve, 500));
        } catch (err) {
          console.log(`   ❌ Failed to attach main image for color ${colorRaw}: ${err.message}`);
        }
      }

      // Step 6: Upload ADDITIONAL IMAGES (back, side, flat) for each color
      let additionalImagesAttached = 0;
      for (const [colorRaw, imgs] of colorImages.entries()) {
        const colorKeyLower = colorRaw.toLowerCase();
        
        // Try to find matching variant color
        let matchedColorKey = null;
        for (const variantColor of Object.keys(colorVariantMap)) {
          if (variantColor.includes(colorKeyLower) || colorKeyLower.includes(variantColor)) {
            matchedColorKey = variantColor;
            break;
          }
        }

        if (!matchedColorKey || !colorVariantMap[matchedColorKey]) {
          console.log(`⚠️ No variants found for color: ${colorRaw}, skipping additional images`);
          continue;
        }

        const variantIds = colorVariantMap[matchedColorKey].ids;
        
        // Filter out frontModel images since we already uploaded them
        const frontModelSrc = colorFrontModel.get(colorRaw);
        const additionalImgs = imgs.filter(img => img !== frontModelSrc);
        
        if (additionalImgs.length === 0) continue;
        
        console.log(`📸 Adding ${additionalImgs.length} additional images for color: ${colorRaw}`);

        for (const src of additionalImgs) {
          try {
            // Upload additional images with variant_ids
            const imgRes = await axios.post(
              `https://${SHOP}/admin/api/${API_VERSION}/products/${productFull.id}/images.json`,
              { 
                image: { 
                  src, 
                  variant_ids: variantIds 
                } 
              },
              { headers: { "X-Shopify-Access-Token": ADMIN_API_TOKEN } }
            );
            console.log(`   ✅ Additional image attached: ${path.basename(src)}`);
            additionalImagesAttached++;
            
            // Small delay between image uploads
            await new Promise(resolve => setTimeout(resolve, 500));
          } catch (err) {
            console.log(`   ❌ Failed to attach additional image: ${path.basename(src)} → ${err.message}`);
          }
        }
      }

      // Step 7: If no frontModel images were attached but we have other images,
      // upload the first available image as main for each color
      if (mainImagesAttached === 0 && colorImages.size > 0) {
        console.log(`⚠️ No frontModel images found, using first available image as main...`);
        for (const [colorRaw, imgs] of colorImages.entries()) {
          if (imgs.length > 0) {
            const colorKeyLower = colorRaw.toLowerCase();
            let matchedColorKey = null;
            for (const variantColor of Object.keys(colorVariantMap)) {
              if (variantColor.includes(colorKeyLower) || colorKeyLower.includes(variantColor)) {
                matchedColorKey = variantColor;
                break;
              }
            }
            
            if (matchedColorKey && colorVariantMap[matchedColorKey]) {
              try {
                await axios.post(
                  `https://${SHOP}/admin/api/${API_VERSION}/products/${productFull.id}/images.json`,
                  { 
                    image: { 
                      src: imgs[0], 
                      variant_ids: colorVariantMap[matchedColorKey].ids 
                    } 
                  },
                  { headers: { "X-Shopify-Access-Token": ADMIN_API_TOKEN } }
                );
                console.log(`   ✅ Fallback main image attached for color: ${colorRaw}`);
                mainImagesAttached++;
              } catch (err) {
                console.log(`   ❌ Failed to attach fallback image: ${err.message}`);
              }
            }
          }
        }
      }

      importedProducts.push({
        style,
        shopifyId: productFull.id,
        title,
        variants: variants.length,
        printingMethods: printingMethods.length,
        mainImagesAttached,
        additionalImagesAttached,
        totalImages: mainImagesAttached + additionalImagesAttached
      });

      console.log(`✅ Successfully imported: ${title} with:`);
      console.log(`   - ${variants.length} total variants (${variants.length / printingMethods.length} per printing method)`);
      console.log(`   - ${mainImagesAttached} main images`);
      console.log(`   - ${additionalImagesAttached} additional images`);

    } catch (err) {
      console.log(`❌ Import error for style ${style}: ${err.message}`);
      if (err.response) {
        console.log("API Response:", err.response.data);
      }
    }
  }

  console.log("\n🚀 Finished importing all styles.");
  return importedProducts;
}

/*************************************************
 * IMPORT ROUTE
 *************************************************/
app.get("/import-by-style-csv", async (req, res) => {
  try {
    const importedProducts = await importByStyleCSV();
    res.json({ 
      success: true, 
      imported: importedProducts.length, 
      products: importedProducts 
    });
  } catch (err) {
    console.error("❌ Import error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

/*************************************************
 * START SERVER
 *************************************************/
const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log("🚀 Server running on port", PORT);
  console.log(`📦 Shopify: ${SHOP}`);
  console.log(`🔌 SanMar API configured for customer: ${SANMAR_CUSTOMER_NUMBER}`);
});