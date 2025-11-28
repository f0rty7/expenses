require('dotenv').config();
const mongoose = require('mongoose');

// Define the same OrderSchema as in server.js
const OrderSchema = new mongoose.Schema({
    platform: String,
    date_ordered: String,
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

// Updated categorization function (same as server.js)
function categorizeItem(itemName) {
    const name = itemName.toLowerCase();
    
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

async function migrateCategorires() {
    try {
        console.log('🔄 Connecting to MongoDB...');
        await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/invoice_db');
        console.log('✅ Connected to MongoDB');

        console.log('\n🔍 Fetching all orders...');
        const orders = await Order.find({});
        console.log(`📊 Found ${orders.length} orders to process`);

        if (orders.length === 0) {
            console.log('ℹ️  No orders to migrate');
            await mongoose.connection.close();
            return;
        }

        let totalUpdated = 0;
        let totalItemsRecategorized = 0;

        console.log('\n🔄 Starting migration...\n');

        for (const order of orders) {
            let orderChanged = false;
            
            for (const item of order.items) {
                const oldCategory = item.category;
                const newCategory = categorizeItem(item.name);
                
                if (oldCategory !== newCategory) {
                    console.log(`  📝 "${item.name}": ${oldCategory} → ${newCategory}`);
                    item.category = newCategory;
                    orderChanged = true;
                    totalItemsRecategorized++;
                }
            }

            if (orderChanged) {
                await order.save();
                totalUpdated++;
                console.log(`✅ Updated order ${order.order_id || order._id}\n`);
            }
        }

        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
        console.log(`✅ Migration completed!`);
        console.log(`   Orders updated: ${totalUpdated}/${orders.length}`);
        console.log(`   Items recategorized: ${totalItemsRecategorized}`);
        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

        await mongoose.connection.close();
        console.log('👋 Database connection closed');
        
    } catch (error) {
        console.error('❌ Migration failed:', error);
        await mongoose.connection.close();
        process.exit(1);
    }
}

// Run migration
migrateCategorires();
