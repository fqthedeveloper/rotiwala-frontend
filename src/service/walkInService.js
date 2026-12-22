import api from "./api";

/*
=========================================
CUSTOMER SEARCH
=========================================
*/
export const searchCustomer = async (phone) => {
  const response = await api.get("/orders/customer-search/", {
    params: { phone },
  });
  return response.data;
};

export const getOrCreateCustomer = async (phone, name = "") => {
  const response = await api.post("/orders/customer-search/", {
    phone,
    name,
  });
  return response.data;
};

/*
=========================================
CREATE NEW WALK-IN CART
=========================================
*/
export const createWalkInCart = async (data) => {
  const response = await api.post("/orders/walkin/cart/create/", data);
  return response.data;
};

/*
=========================================
ALL ACTIVE CARTS
=========================================
*/
export const getWalkInCarts = async () => {
  const response = await api.get("/orders/walkin/cart/");
  return response.data;
};

/*
=========================================
SINGLE CART
=========================================
*/
export const getWalkInCart = async (cartId) => {
  const response = await api.get(`/orders/walkin/cart/${cartId}/`);
  return response.data;
};

/*
=========================================
UPDATE CUSTOMER
=========================================
*/
export const updateWalkInCart = async (cartId, data) => {
  const response = await api.patch(`/orders/walkin/cart/${cartId}/update/`, data);
  return response.data;
};

/*
=========================================
ADD ITEM TO CART
=========================================
*/
export const addItemToCart = async (cartId, menuItem, quantity = 1, variantId = null) => {
  const payload = {
    menu_item: menuItem,
    quantity,
  };
  if (variantId) {
    payload.variant = variantId;
  }
  const response = await api.post(`/orders/walkin/cart/${cartId}/add-item/`, payload);
  return response.data;
};

/*
=========================================
UPDATE CART ITEM
=========================================
*/
export const updateCartItem = async (itemId, quantity) => {
  const response = await api.patch(`/orders/walkin/cart/item/${itemId}/`, {
    quantity,
  });
  return response.data;
};

/*
=========================================
DELETE CART ITEM
=========================================
*/
export const deleteCartItem = async (itemId) => {
  const response = await api.delete(`/orders/walkin/cart/item/${itemId}/delete/`);
  return response.data;
};

/*
=========================================
CLEAR ALL CART ITEMS
=========================================
*/
export const clearWalkInCartItems = async (cartId) => {
  const response = await api.post(`/orders/walkin/cart/${cartId}/clear-items/`);
  return response.data;
};

/*
=========================================
PLACE WALK-IN ORDER (supports discount_id)
=========================================
*/
export const placeWalkInCart = async (cartId, payload = {}) => {
  const response = await api.post(`/orders/walkin/cart/${cartId}/place/`, payload);
  return response.data;
};

/*
=========================================
UPDATE WALK-IN ORDER
=========================================
*/
export const updateWalkInOrder = async (orderId, data) => {
  const response = await api.patch(`/orders/walkin/order/${orderId}/update/`, data);
  return response.data;
};

/*
=========================================
ADD ITEM TO WALK-IN ORDER
=========================================
*/
export const addItemToOrder = async (orderId, menuItem, quantity = 1) => {
  const response = await api.post(`/orders/walkin/order/${orderId}/add-item/`, {
    menu_item: menuItem,
    quantity,
  });
  return response.data;
};

/*
=========================================
UPDATE WALK-IN ORDER ITEM
=========================================
*/
export const updateOrderItem = async (itemId, quantity) => {
  const response = await api.patch(`/orders/walkin/order/item/${itemId}/`, {
    quantity,
  });
  return response.data;
};

/*
=========================================
DELETE WALK-IN ORDER ITEM
=========================================
*/
export const deleteOrderItem = async (itemId) => {
  const response = await api.delete(`/orders/walkin/order/item/${itemId}/delete/`);
  return response.data;
};

/*
=========================================
GET ACTIVE DISCOUNTS FOR A SHOP
=========================================
*/
export const getActiveDiscounts = async (shopId) => {
  try {
    const response = await api.get(`/discounts/?shop=${shopId}&is_active=true`);
    return response.data;
  } catch (error) {
    console.error("❌ getActiveDiscounts error:", error);
    throw error;
  }
};

/*
=========================================
FAST BILLING POS ENDPOINTS
=========================================
*/
export const getPosMeta = async (shopId = null) => {
  const params = shopId ? { shop_id: shopId } : {};
  const response = await api.get("/orders/walkin/pos/meta/", { params });
  return response.data;
};

export const getPosContacts = async ({ q = "", tab = "ALL" } = {}) => {
  const response = await api.get("/orders/walkin/pos/contacts/", {
    params: { q, tab },
  });
  return response.data;
};

export const savePosContact = async ({ phone, name, is_fav = false }) => {
  const response = await api.post("/orders/walkin/pos/contacts/", {
    phone,
    name,
    is_fav,
  });
  return response.data;
};

export const togglePosContactFav = async (contactId) => {
  const response = await api.patch(
    `/orders/walkin/pos/contacts/${contactId}/toggle-fav/`
  );
  return response.data;
};

export const getPosHistory = async ({ tab = "COMPLETED", q = "", shopId = null } = {}) => {
  const params = { tab, q };
  if (shopId) params.shop_id = shopId;
  const response = await api.get("/orders/walkin/pos/history/", { params });
  return response.data;
};

export const placePosOrder = async (payload) => {
  const response = await api.post("/orders/walkin/pos/place/", payload);
  return response.data;
};

export const cancelPosOrder = async (orderId, reason) => {
  const response = await api.post(`/orders/walkin/pos/${orderId}/cancel/`, {
    reason,
  });
  return response.data;
};