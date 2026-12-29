
import 'dotenv/config'
import express from 'express'
import cors from 'cors'
import { MongoClient, ObjectId } from 'mongodb';
import Stripe from "stripe";
import { jwtVerify, createRemoteJWKSet } from 'jose'
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

const app = express()

// Middleware
app.use(cors())
app.use(express.json())

const PORT = process.env.PORT || 8000

const client = new MongoClient(process.env.MONGO_URL);
export async function connectToMongoDB() {
    try {
        await client.connect();
        console.log("You successfully connected to MongoDB!");
        return client;
    } catch (err) {
        console.dir(err);
    }
}
const connectToMongoClient = await connectToMongoDB()
const db = connectToMongoClient.db('PizzaHub')
const usersCollection = db.collection('user');
const menus = db.collection('menus')
const carts = db.collection('carts')
const orders = db.collection('orders')
const paymentCollection = db.collection('payments')

app.get('/', (req, res) => {
    res.send('Server is running!')
})

// Get all available menu categories
app.get("/menu-categories", async (req, res) => {
    try {
        const result = await menus.find(
            {},
            {
                projection: {
                    category: 1,
                    "menuData.category": 1,
                },
            }
        ).toArray();

        const categoryMap = new Map();

        result.forEach((item) => {
            const categoryNames = [
                item.category,
                item.menuData?.category,
            ];

            categoryNames.forEach((name) => {
                if (typeof name === "string" && name.trim()) {
                    const value = name.trim();

                    if (!categoryMap.has(value.toLowerCase())) {
                        categoryMap.set(value.toLowerCase(), value);
                    }
                }
            });
        });

        const categories = [...categoryMap.values()].sort();

        res.send(categories);

    } catch (error) {
        console.error("Get categories error:", error);

        res.status(500).send({
            message: "Failed to fetch categories",
        });
    }
});
// Verify that the request comes from our Next.js server
const getMenuAccessUser = async (req) => {
    const secret = process.env.INTERNAL_API_SECRET;

    if (
        !secret ||
        req.get("x-internal-api-secret") !== secret
    ) {
        return null;
    }

    const email = req.get("x-user-email");

    if (!email) {
        return null;
    }

    return await usersCollection.findOne({ email });
};


// Check whether the user can access all menus
const canAccessAllMenus = (user) => {
    return (
        user?.premium === true ||
        user?.role === "vendor" ||
        user?.role === "admin"
    );
};


// Get the same six allowed menus every time
const getFreeMenuIds = async () => {
    const freeMenus = await menus
        .find({})
        .sort({ _id: 1 })
        .limit(6)
        .project({ _id: 1 })
        .toArray();

    return freeMenus.map((item) => item._id);
};
// menus api 

// Get menus
app.get("/menus", async (req, res) => {
    try {
        const query = {};

        // Vendor email filter
        if (req.query.email) {
            query.email = req.query.email;
        }

        // Get logged-in user
        const user = await getMenuAccessUser(req);

        // Free users can access only six fixed menus
        if (!canAccessAllMenus(user)) {
            const allowedMenuIds = await getFreeMenuIds();

            query._id = {
                $in: allowedMenuIds,
            };
        }

        const result = await menus
            .find(query)
            .sort({ _id: 1 })
            .toArray();

        const formattedMenus = result.map((item) => ({
            ...item,
            ...(item.menuData || {}),
            _id: item._id,
            email: item.email,
        }));

        res.send(formattedMenus);

    } catch (error) {
        console.error("Get menus error:", error);

        res.status(500).send({
            success: false,
            message: "Failed to fetch menu items",
        });
    }
});

//single menu
app.get("/menus/:id", async (req, res) => {
    try {
        const { id } = req.params;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                success: false,
                message: "Invalid menu ID",
            });
        }

        const menu = await menus.findOne({
            _id: new ObjectId(id),
        });

        if (!menu) {
            return res.status(404).send({
                success: false,
                message: "Menu not found",
            });
        }

        const user = await getMenuAccessUser(req);

        // Check free user access
        if (!canAccessAllMenus(user)) {
            const allowedMenuIds = await getFreeMenuIds();

            const hasAccess = allowedMenuIds.some(
                (menuId) =>
                    menuId.toString() === menu._id.toString()
            );

            if (!hasAccess) {
                return res.status(403).send({
                    success: false,
                    message: "Upgrade to Premium to access this menu",
                });
            }
        }

        const formattedMenu = {
            ...menu,
            ...(menu.menuData || {}),
            _id: menu._id,
            email: menu.email,
        };

        res.send(formattedMenu);

    } catch (error) {
        console.error("Get single menu error:", error);

        res.status(500).send({
            success: false,
            message: "Failed to fetch menu details",
        });
    }
});
//post menu
app.post('/menus', async (req, res) => {
    const postData = req.body
    const result = await menus.insertOne(postData)
    res.send(result)
})

// Update menu

app.patch("/menus/:id", async (req, res) => {
    try {
        const { id } = req.params;
        const updatedData = req.body;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                message: "Invalid menu ID",
            });
        }

        const { _id, email, menuData, ...rest } = updatedData;

        // Support both nested and flat request data
        const menuFields = menuData
            ? { ...menuData, ...rest }
            : rest;

        const updateFields = {};

        Object.entries(menuFields).forEach(([key, value]) => {
            updateFields[`menuData.${key}`] = value;
        });

        const result = await menus.updateOne(
            { _id: new ObjectId(id) },
            { $set: updateFields }
        );

        if (result.matchedCount === 0) {
            return res.status(404).send({
                message: "Menu not found",
            });
        }

        res.send({
            success: true,
            message: "Menu updated successfully",
        });

    } catch (error) {
        console.error("Update menu error:", error);

        res.status(500).send({
            message: error.message,
        });
    }
});

//delete menu

app.delete("/menus/:id", async (req, res) => {
    try {
        const { id } = req.params;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                success: false,
                message: "Invalid menu ID",
            });
        }

        const result = await menus.deleteOne({
            _id: new ObjectId(id),
        });

        if (result.deletedCount === 0) {
            return res.status(404).send({
                success: false,
                message: "Menu item not found",
            });
        }

        res.send({
            success: true,
            message: "Menu item deleted successfully",
        });

    } catch (error) {
        console.error("Delete menu error:", error);

        res.status(500).send({
            success: false,
            message: "Failed to delete menu item",
        });
    }
});
// menus api 

// carts api 
app.get('/carts', async (req, res) => {
    const cursor = carts.find({})
    const result = await cursor.toArray()
    res.send(result)
})
app.get('/carts/:email', async (req, res) => {
    const email = req.params.email
    const details = await carts.find({ email: email }).toArray();
    res.send(details)
})

app.patch('/carts/:id', async (req, res) => {
    const id = req.params.id
    const { quantity } = req.body
    const update = await carts.updateOne(
        {
            _id: new ObjectId(id)
        },
        {
            $set: { quantity: Number(quantity) }
        }
    )
    res.send(update)
})

app.delete('/carts/:id', async (req, res) => {
    const id = req.params.id
    const result = await carts.deleteOne({
        _id: new ObjectId(id)
    })
    res.send(result)
})

app.post('/carts', async (req, res) => {
    const cartDetails = req.body
    const result = await carts.insertOne(cartDetails)
    res.send(result)

})
// carts api 

// ALL ORDER API

app.get("/orders", async (req, res) => {
    try {
        const query = {};

        // Customer email filter
        if (req.query.email) {
            query.email = req.query.email;
        }

        const result = await orders
            .find(query)
            .sort({ date: -1 })
            .toArray();

        res.send(result);

    } catch (error) {
        console.error("Get orders error:", error);

        res.status(500).send({
            message: "Failed to fetch orders",
        });
    }
});

// Create Order

app.post('/orders', async (req, res) => {
    try {
        const orderDetails = req.body;

        const { items, details, email } = orderDetails;

        // Basic validation
        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).send({
                success: false,
                message: "Order items are required",
            });
        }

        if (!details || !email) {
            return res.status(400).send({
                success: false,
                message: "Customer details and email are required",
            });
        }

        const validatedItems = [];

        // Validate every menu item
        for (const item of items) {
            if (!item.menuId || !ObjectId.isValid(item.menuId)) {
                return res.status(400).send({
                    success: false,
                    message: `Invalid menu ID for ${item.name || "an item"}`,
                });
            }

            const menu = await menus.findOne({
                _id: new ObjectId(item.menuId),
            });

            if (!menu) {
                return res.status(404).send({
                    success: false,
                    message: `Menu item not found: ${item.name || item.menuId}`,
                });
            }

            // Support both flat and nested menu documents
            const menuData = menu.menuData || menu;

            const quantity = Math.max(1, Number(item.quantity) || 1);
            const price = Number(menuData.price);

            if (!Number.isFinite(price) || price < 0) {
                return res.status(400).send({
                    success: false,
                    message: `Invalid price for ${menuData.name || "menu item"}`,
                });
            }

            validatedItems.push({
                menuId: menu._id.toString(),
                name: menuData.name || item.name || "Menu Item",
                category: menuData.category || item.category || "",
                description: menuData.description || item.description || "",
                imageUrl: menuData.imageUrl || item.imageUrl || "",
                location: menuData.location || item.location || "",
                price,
                quantity,
                itemTotal: price * quantity,
            });
        }

        // Calculate total price
        const totalPrice = validatedItems.reduce(
            (total, item) => total + item.itemTotal,
            0
        );

        // Generate menu name from validated items
        const menuName = validatedItems
            .map(item => item.name)
            .join(", ");

        // Generate locations
        const locations = [
            ...new Set(
                validatedItems
                    .map(item => item.location)
                    .filter(Boolean)
            ),
        ];

        const location = locations.join(", ");

        // Final order document
        const newOrder = {
            ...orderDetails,

            items: validatedItems,

            menuId: validatedItems[0].menuId,

            menuName,
            location,

            totalPrice,
            price: totalPrice,

            orderNumber: Date.now(),

            orderStatus: "processing",
            paymentStatus: orderDetails.paymentStatus || "pending",

            date: orderDetails.date || new Date().toISOString(),
        };

        const result = await orders.insertOne(newOrder);

        res.status(201).send({
            success: true,
            message: "Order placed successfully",
            insertedId: result.insertedId,
            orderNumber: newOrder.orderNumber,
        });

    } catch (error) {
        console.error("Create order error:", error);

        res.status(500).send({
            success: false,
            message: error.message,
        });
    }
});

// Get Vendor Orders
app.get('/vendor/orders/:email', async (req, res) => {
    try {
        const email = req.params.email;

        const vendor = await usersCollection.findOne({ email });

        if (!vendor || vendor.role !== "vendor") {
            return res.status(403).send({
                success: false,
                message: "Only vendors can access these orders",
            });
        }

        // Get vendor's menu items
        const vendorMenus = await menus.find({ email }).toArray();

        if (vendorMenus.length === 0) {
            return res.send([]);
        }

        const menuIds = vendorMenus.map(menu => menu._id.toString());

        // Support flat and nested menu documents
        const oldOrderConditions = vendorMenus.flatMap(menu => {
            const menuData = menu.menuData || menu;

            return [
                {
                    menuName: menuData.name,
                    location: menuData.location,
                },
                {
                    items: {
                        $elemMatch: {
                            name: menuData.name,
                            location: menuData.location,
                        },
                    },
                },
            ];
        });

        const result = await orders.find({
            $or: [
                // Old single menuId format
                { menuId: { $in: menuIds } },

                // Multiple items in one order
                { "items.menuId": { $in: menuIds } },

                // Support old orders without menuId
                ...oldOrderConditions,
            ],
        })
            .sort({ date: -1 })
            .toArray();

        res.send(result);

    } catch (error) {
        console.error("Vendor orders error:", error);

        res.status(500).send({
            success: false,
            message: error.message,
        });
    }
});

// Vendor Accept / Reject Order
app.patch('/vendor/orders/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { email, orderStatus } = req.body;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                success: false,
                message: "Invalid order ID",
            });
        }

        if (!["confirmed", "rejected"].includes(orderStatus)) {
            return res.status(400).send({
                success: false,
                message: "Invalid order status",
            });
        }

        // Verify vendor
        const vendor = await usersCollection.findOne({ email });

        if (!vendor || vendor.role !== "vendor") {
            return res.status(403).send({
                success: false,
                message: "Only vendors can update orders",
            });
        }

        // Find order
        const order = await orders.findOne({
            _id: new ObjectId(id),
        });

        if (!order) {
            return res.status(404).send({
                success: false,
                message: "Order not found",
            });
        }

        // Get all menus owned by this vendor
        const vendorMenus = await menus.find({ email }).toArray();

        const vendorMenuIds = vendorMenus.map(menu =>
            menu._id.toString()
        );

        // Check ownership through top-level menuId
        const ownsMainMenu =
            order.menuId &&
            vendorMenuIds.includes(order.menuId.toString());

        // Check ownership through order items
        const ownsOrderItem = Array.isArray(order.items) &&
            order.items.some(item =>
                item.menuId &&
                vendorMenuIds.includes(item.menuId.toString())
            );

        // Check old orders without menuId
        const ownsOldMenu = vendorMenus.some(menu => {
            const menuData = menu.menuData || menu;

            return (
                menuData.name === order.menuName &&
                menuData.location === order.location
            );
        });

        if (!ownsMainMenu && !ownsOrderItem && !ownsOldMenu) {
            return res.status(403).send({
                success: false,
                message: "You cannot update this order",
            });
        }

        // Check order status
        if (order.orderStatus !== "processing") {
            return res.status(400).send({
                success: false,
                message: "This order has already been processed",
            });
        }

        // Update order status
        const result = await orders.updateOne(
            { _id: new ObjectId(id) },
            {
                $set: { orderStatus },
            }
        );

        res.send({
            success: true,
            message: "Order status updated successfully",
            result,
        });

    } catch (error) {
        res.status(500).send({
            success: false,
            message: error.message,
        });
    }
});

// Admin Update Order Status
app.patch('/orders/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { orderStatus } = req.body;

        const allowedStatuses = [
            "pending",
            "processing",
            "confirmed",
            "delivered",
            "rejected",
        ];

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                message: "Invalid order ID",
            });
        }

        if (!allowedStatuses.includes(orderStatus)) {
            return res.status(400).send({
                message: "Invalid order status",
            });
        }

        const result = await orders.updateOne(
            { _id: new ObjectId(id) },
            { $set: { orderStatus } }
        );

        if (result.matchedCount === 0) {
            return res.status(404).send({
                message: "Order not found",
            });
        }

        res.send(result);

    } catch (error) {
        res.status(500).send({
            message: error.message,
        });
    }
});

// all order api

// user api
app.get('/user', async (req, res) => {
    const cursor = usersCollection.find({})
    const result = await cursor.toArray()
    res.send(result)
})

// Admin: Update User Role
app.patch("/users/:id", async (req, res) => {
    try {
        const { id } = req.params;
        const { role } = req.body;

        const allowedRoles = ["customer", "vendor", "admin"];

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                success: false,
                message: "Invalid user ID",
            });
        }

        if (!allowedRoles.includes(role)) {
            return res.status(400).send({
                success: false,
                message: "Invalid role",
            });
        }

        const result = await usersCollection.updateOne(
            { _id: new ObjectId(id) },
            {
                $set: { role },
            }
        );

        if (result.matchedCount === 0) {
            return res.status(404).send({
                success: false,
                message: "User not found",
            });
        }

        res.send({
            success: true,
            message: "User role updated successfully",
        });

    } catch (error) {
        console.error("Update user error:", error);

        res.status(500).send({
            success: false,
            message: error.message,
        });
    }
});

// User: Update Own Profile
app.patch("/users/:id/profile", async (req, res) => {
    try {
        const { id } = req.params;
        const { name, image, phone } = req.body;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                success: false,
                message: "Invalid user ID",
            });
        }

        const updatedData = {};

        if (typeof name === "string") {
            updatedData.name = name.trim();
        }

        if (typeof image === "string") {
            updatedData.image = image.trim();
        }

        if (typeof phone === "string") {
            updatedData.phone = phone.trim();
        }

        if (Object.keys(updatedData).length === 0) {
            return res.status(400).send({
                success: false,
                message: "No valid profile information provided",
            });
        }

        const result = await usersCollection.updateOne(
            { _id: new ObjectId(id) },
            {
                $set: updatedData,
            }
        );

        if (result.matchedCount === 0) {
            return res.status(404).send({
                success: false,
                message: "User not found",
            });
        }

        res.send({
            success: true,
            message: "Profile updated successfully",
        });

    } catch (error) {
        console.error("Profile update error:", error);

        res.status(500).send({
            success: false,
            message: error.message,
        });
    }
});

app.get("/users/:id/profile", async (req, res) => {
    try {
        const { id } = req.params;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                success: false,
                message: "Invalid user ID",
            });
        }

        const user = await usersCollection.findOne(
            { _id: new ObjectId(id) },
            {
                projection: {
                    name: 1,
                    email: 1,
                    image: 1,
                    phone: 1,
                    role: 1,
                },
            }
        );

        if (!user) {
            return res.status(404).send({
                success: false,
                message: "User not found",
            });
        }

        res.send({
            success: true,
            user,
        });

    } catch (error) {
        console.error("Get profile error:", error);

        res.status(500).send({
            success: false,
            message: error.message,
        });
    }
});
// Delete user
app.delete("/users/:id", async (req, res) => {
    try {
        const { id } = req.params;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                success: false,
                message: "Invalid user ID",
            });
        }

        const result = await usersCollection.deleteOne({
            _id: new ObjectId(id),
        });

        if (result.deletedCount === 0) {
            return res.status(404).send({
                success: false,
                message: "User not found",
            });
        }

        res.send({
            success: true,
            message: "User deleted successfully",
        });
    } catch (error) {
        console.error(error);

        res.status(500).send({
            success: false,
            message: "Failed to delete user",
        });
    }
});


// Payments Related APIs

app.post("/payments/checkout-verify", async (req, res) => {
    const { sessionId } = req.body;

    if (!sessionId) {
        return res.send({
            success: false,
            message: "Session ID is required",
        });
    }

    const {
        status,
        payment_status,
        customer_email,
        metadata,
        payment_intent,
    } = await stripe.checkout.sessions.retrieve(sessionId);

    // 1. Check if this is a used session
    // 2. Check if the session ID belongs to the currently logged-in user
    // 3. Insert sessionId into the payment Collection
    // 4. Update user information as a premium user

    if (status === "complete" && payment_status === "paid") {
        const sessionQuery = { sessionId };

        const existingPayment = await paymentCollection.findOne(sessionQuery);

        if (existingPayment) {
            return res.send({
                success: false,
                message: "Payment already verified",
            });
        }

        const payment = {
            sessionId,
            status,
            payment_status,
            customer_email,
            userId: metadata.userId,
            payment_date: new Date(),
            payment_intent,
        };

        const result = await paymentCollection.insertOne(payment);

        // Update the user table
        const query = {
            _id: new ObjectId(metadata.userId),
        };

        console.log("Updating user to premium:", query);

        const updatedDoc = {
            $set: {
                premium: true,
            },
        };

        const updateResult = await usersCollection.updateOne(query, updatedDoc);

        res.send({
            success: true,
            result,
            updateResult,
        });

        return;
    }

    res.send({
        success: false,
        message: "Payment verification failed",
    });
});


app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`)
})


export default app;