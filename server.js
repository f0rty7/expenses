require('dotenv').config();
const express = require('express');
const multer = require('multer');
const fs = require('fs');
const pdf = require('pdf-parse');
const OpenAI = require('openai');
const cors = require('cors');
const { z } = require('zod');
const { zodResponseFormat } = require('openai/helpers/zod');
const mongoose = require('mongoose');

const app = express();
const upload = multer({ dest: 'uploads/' });

// Point to your LOCAL GPU machine
const openai = new OpenAI({
    baseURL: process.env.LOCAL_LLM_URL, 
    apiKey: process.env.OPENAI_API_KEY
});

// Connect to MongoDB
mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/invoice_db')
.then(() => console.log('✅ Connected to MongoDB'))
.catch(err => console.error('❌ MongoDB Connection Error:', err));

// Define Mongoose Schema
const OrderSchema = new mongoose.Schema({
    platform: String,
    date_ordered: String, // Keeping as String to match Zod schema, or could parse to Date
    total_amount: Number,
    order_id: { type: String, unique: true },
    items: [{
        name: String,
        amount: Number,
        category: String
    }],
    added_by: String
}, { timestamps: true });

const Order = mongoose.model('Order', OrderSchema);

app.use(express.json());
app.use(express.static('public'));
app.use(cors());

// In-memory storage for chat history (per session/thread)
const chatHistory = {};

// Define structured output schema for invoice parsing
const ResponseSchema = z.object({
    platform: z.string().describe("The delivery platform name: zepto, swiggy instamart, or blinkit"),
    date_ordered: z.string().describe("Order date in ISO 8601 format (YYYY-MM-DDTHH:mm:ss)"),
    total_amount: z.number().describe("Grand total amount of the order"),
    order_id: z.string().describe("Unique order identifier like order number, order id, etc."),
    items: z.array(
        z.object({
            name: z.string().describe("Item name and description"),
            amount: z.number().describe("Total amount paid for this item not the product rate"),
            category: z.string().describe("Item category based on product type")
        })
    ).describe("List of all items in the order"),
    added_by: z.string().describe("User who uploaded the invoice")
});

// Dynamic categorization function - customize this to your needs
function categorizeItem(itemName) {
    const name = itemName.toLowerCase();
    
    // Define your custom category rules here
    const categories = [
        // 1. Groceries & Vegetables
        {
            regex: /\b(onion|beetroot|leaves|leaf|potato|tomato|ginger|garlic|chilli|lemon|coriander|spinach|palak|carrot|cauliflower|cabbage|cucumber|capsicum|gourd|okra|bhindi|brinjal|mushroom|peas|beans|vegetable|vegetables|fresh produce|rice|dal|pulse|lady finger|methi|fenugreek|idli|dosa|batter|lentil|flour|atta|sooji|besan|maida|sugar|salt|jaggery|poha|grain|grains|oil|ghee|groundnut|peanut)\b/i,
            category: 'Groceries'
        },
        
        // 2. Dairy
        {
            regex: /\b(milk|curd|yogurt|dahi|paneer|cheese|butter|cream|margarine|lassi|buttermilk|ghee|milk powder|condensed milk)\b/i,
            category: 'Dairy'
        },
        
        // 3. Snacks & Munchies
        {
            regex: /\b(chip|chips|nacho|kurkure|lays|bingo|pringles|doritos|namkeen|bhujia|mixture|sev|popcorn|makhana|cracker|snack|packaged snack)\b/i,
            category: 'Snacks & Munchies'
        },
        
        // 4. Beverages
        {
            regex: /\b(juice|fruit juice|soft drink|cola|soda|mineral water|water bottle|cold drink|drink|energy drink|tea|coffee|chai|tea bag|green tea|coffee powder|health drink|malt drink|beverage)\b/i,
            category: 'Beverages'
        },
        
        // 5. Tobacco Products (with brand names / common cigarettes in India)
        {
            regex: /\b(cigarette|tobacco|cigar|vape|hookah|pan|paan|supari|stellar define|chewing tobacco|rolling paper|lighter|smoke|\bGold\s*Flake\b|\bWills\s*(?:Classic|Navy\s*Cut)\b|\bClassic\b|\bNavy\s*Cut\b|\bFour\s*Square\b|\bBenson\s*&\s*Hedges\b|\bMarlboro\b|\bBristol\b|\bInsignia\b|\bPlayers\b|\bScissors\b|\bCapstan\b|\bBerkeley\b|\bRed\s*&\s*White\b)\b/i,
            category: 'Tobacco'
        },        
        // 6. Savories | Sweet tooth
        {
            regex: /\b(chocolate|candy|sweet|sweets|mithai|barfi|ladoo|pedha|halwa|dessert|ice cream|ice-cream|icecream|cornetto|popsicle|frozen dessert|cookie|biscuit|wafer|cake|pastry|sweet snack)\b/i,
            category: 'Savories | Sweet Tooth'
        },
        
        // 7. Others
        {
            regex: /.*/i,
            category: 'Others'
        }
    ];    
    // Find matching category
    for (const { regex, category } of categories) {
        if (regex.test(name)) {
            return category;
        }
    }
    
    return 'Other'; // Default category
}

// Calculate accurate total from items
function calculateTotal(items) {
    if (!items || items.length === 0) return 0;
    return items.reduce((sum, item) => sum + (item.amount || 0), 0);
} 

app.post('/upload', upload.single('file'), async (req, res) => {
    try {
        const file = req.file;
        if (!file) return res.status(400).send("No file uploaded.");
        
        const fileId = Date.now().toString(); 
        let extractedText = "";
        let imageBase64 = null;
        let fileType = "text";
        
        console.log(`Processing file: ${file.originalname} (${file.mimetype})`);
        
        // 1. Parse PDF Text locally
        if (file.mimetype === 'application/pdf') {
            const dataBuffer = fs.readFileSync(file.path);
            const data = await pdf(dataBuffer);
            extractedText = data.text;
            console.log('extracted text\n', extractedText)
            console.log(`Extracted ${extractedText.length} characters from PDF using PDFLoader`);
        } 
        // 2. Handle Images (Convert to Base64)
        else if (file.mimetype.startsWith('image/')) {
            const imageBuffer = fs.readFileSync(file.path);
            imageBase64 = imageBuffer.toString('base64');
            fileType = "image";
        }
        
        // Initialize Chat History with System Context
        chatHistory[fileId] = [
            { 
                role: "system", 
                content: "You are an invoice parsing assistant. Extract structured data from grocery delivery receipts (Zepto, Swiggy Instamart, Blinkit, etc.). Identify the platform, order date, total amount, and all items with their quantities, amounts, and categories. Categorize items as: Groceries (packaged goods like rice, oil, tea), Vegetables (fresh produce), Dairy (milk products, paneer), Drinks (beverages), or Other." 
            }
        ];
        
        // Inject PDF text into context immediately
        if (fileType === "text") {
            chatHistory[fileId].push({
                role: "system",
                content: `CONTEXT FROM UPLOADED FILE:\n\n${extractedText}`
            });
        }
        
        // Clean up temp file
        fs.unlinkSync(file.path);
        
        res.json({ success: true, fileId, fileType, imageBase64 });
    } catch (error) {
        console.error("File processing error:", error);
        res.status(500).send("Processing failed");
    }
});

app.post('/chat', async (req, res) => {
    try {
        const { message, fileId, isImage, imageBase64, added_by } = req.body;
        
        if (!chatHistory[fileId]) {
            return res.status(404).json({ error: "Session expired or file not found" });
        }
        
        // Prepare the User Message
        const userMessage = { role: "user", content: [] };
        
        if (isImage && imageBase64) {
            // Vision Request
            userMessage.content = [
                { type: "text", text: message },
                {
                    type: "image_url",
                    image_url: { url: `data:image/jpeg;base64,${imageBase64}` }
                }
            ];
        } else {
            // Text Request
            userMessage.content = message;
        }
        
        chatHistory[fileId].push(userMessage);
        
        console.log("Sending request to Local GPU...");
        
        const completion = await openai.beta.chat.completions.parse({
            model: process.env.LOCAL_MODEL_NAME,
            messages: chatHistory[fileId],
            temperature: 0,
            response_format: zodResponseFormat(ResponseSchema, "structured_response"),
        });
        
        const structuredAnswer = completion.choices[0].message.parsed;
        // console.log("Structured Response received:", structuredAnswer);
        
        // Add the user name from request body to the structured response
        if (added_by) {
            structuredAnswer.added_by = added_by;
        }
        
        // Apply custom categorization to each item
        if (structuredAnswer.items && structuredAnswer.items.length > 0) {
            structuredAnswer.items.forEach(item => {
                item.category = categorizeItem(item.name);
                // console.log("✅ Applied custom categorization to item:", item.name, "->", item.category);
            });
            console.log("✅ Applied custom categorization to items");
            
            // Recalculate total amount (LLM can be inaccurate)
            const calculatedTotal = calculateTotal(structuredAnswer.items);
            if (calculatedTotal !== structuredAnswer.total_amount) {
                console.log(`⚠️  Corrected total: ${structuredAnswer.total_amount} → ${calculatedTotal}`);
                structuredAnswer.total_amount = calculatedTotal;
            }
        }
        
        // Save/Update in MongoDB
        try {
            if (structuredAnswer.order_id) {
                const order = await Order.findOneAndUpdate(
                    { order_id: structuredAnswer.order_id },
                    structuredAnswer,
                    { upsert: true, new: true }
                );
                console.log("✅ Order saved/updated in MongoDB:", order.order_id);
            } else {
                console.warn("⚠️ No order_id found, skipping MongoDB save.");
            }
        } catch (dbError) {
            console.error("❌ MongoDB Error:", dbError);
        }
        
        // Add Bot Answer to History (store the full structured response)
        chatHistory[fileId].push({ 
            role: "assistant", 
            content: JSON.stringify(structuredAnswer) 
        });
        
        res.json({ 
            invoice: structuredAnswer
        });
        
    } catch (error) {
        console.error("Local Inference Error:", error);
        res.status(500).json({ error: "Failed to get response from local model. Check console." });
    }
});

app.get('/orders', async (req, res) => {
    try {
        const orders = await Order.find().sort({ createdAt: -1 });
        res.json(orders);
    } catch (error) {
        console.error("Error fetching orders:", error);
        res.status(500).json({ error: "Failed to fetch orders" });
    }
});

const PORT = 3000;
app.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));