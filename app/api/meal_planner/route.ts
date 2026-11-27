import { NextRequest, NextResponse } from "next/server";
import { RateLimitError } from "openai";
import { z } from "zod";
import { openRouter, openRouterTextOptions } from "@/lib/openrouter";

const UNSPLASH_ACCESS_KEY = process.env.UNSPLASH_ACCESS_KEY;

const nutritionSchema = z.object({
  calories: z.number().nonnegative().finite(),
  protein: z.number().nonnegative().finite(),
  carbs: z.number().nonnegative().finite(),
  fats: z.number().nonnegative().finite(),
});

const mealPlanSchema = z.object({
  date: z.string(),
  summary: z.string(),
  total_nutrition: nutritionSchema,
  meals: z.array(z.object({
    type: z.string().min(1),
    name: z.string().min(1),
    description: z.string(),
    items: z.array(z.string()).min(1),
    nutrition: nutritionSchema,
    tips: z.string(),
  })).min(1),
});

interface UserProfile {
  daily_calorie_goal?: number;
  daily_protein_goal?: number;
  daily_carbs_goal?: number;
  daily_fats_goal?: number;
  dietary_restrictions?: string[];
  disliked_foods?: string[];
  goal_type?: string;
}

// Function to get food image from Unsplash
async function getUnsplashFoodImage(
  mealName: string,
  items: string[],
  mealType: string
): Promise<string | null> {
  try {
    // Try specific search first with main ingredients
    const mainIngredients = items.slice(0, 3).join(" ");
    let searchQuery = `${mainIngredients} ${mealType} food dish meal`;

    let response = await fetch(
      `https://api.unsplash.com/search/photos?query=${encodeURIComponent(
        searchQuery
      )}&per_page=5&orientation=landscape&content_filter=high`,
      {
        headers: {
          Authorization: `Client-ID ${UNSPLASH_ACCESS_KEY}`,
        },
      }
    );

    if (!response.ok) {
      console.error(`Unsplash API error: ${response.status}`);
      return null;
    }

    let data = await response.json();

    // If no results, try generic meal type search
    if (!data.results || data.results.length === 0) {
      searchQuery = `${mealType} food healthy meal`;
      response = await fetch(
        `https://api.unsplash.com/search/photos?query=${encodeURIComponent(
          searchQuery
        )}&per_page=5&orientation=landscape&content_filter=high`,
        {
          headers: {
            Authorization: `Client-ID ${UNSPLASH_ACCESS_KEY}`,
          },
        }
      );
      data = await response.json();
    }

    // Return a random image from top 5 results for variety
    if (data.results && data.results.length > 0) {
      const randomIndex = Math.floor(
        Math.random() * Math.min(data.results.length, 5)
      );
      return data.results[randomIndex]?.urls?.regular || null;
    }

    return null;
  } catch (error) {
    console.error("Unsplash image fetch error:", error);
    return null;
  }
}

// Improved placeholder with varied high-quality food images based on meal type
function getPlaceholderImage(mealType: string): string {
  const typeLower = mealType.toLowerCase();

  // High-quality static fallback images from Unsplash
  const images = {
    breakfast:
      "https://images.unsplash.com/photo-1533089860892-a7c09db4888b?w=1024&h=576&fit=crop&q=80",
    lunch:
      "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=1024&h=576&fit=crop&q=80",
    dinner:
      "https://images.unsplash.com/photo-1555939594-58d7cb561ad1?w=1024&h=576&fit=crop&q=80",
    snack:
      "https://images.unsplash.com/photo-1567620905732-2d1ec7bb7445?w=1024&h=576&fit=crop&q=80",
    generic:
      "https://images.unsplash.com/photo-1540189549336-e6e99c3679fe?w=1024&h=576&fit=crop&q=80",
  };

  if (typeLower.includes("breakfast") || typeLower.includes("早餐")) {
    return images.breakfast;
  } else if (typeLower.includes("lunch") || typeLower.includes("午餐")) {
    return images.lunch;
  } else if (typeLower.includes("dinner") || typeLower.includes("晚餐")) {
    return images.dinner;
  } else if (
    typeLower.includes("snack") ||
    typeLower.includes("加餐") ||
    typeLower.includes("零食")
  ) {
    return images.snack;
  }

  return images.generic;
}

export async function POST(request: NextRequest) {
  try {
    if (!openRouter) {
      console.error("OPENROUTER_API_KEY is not set");
      return NextResponse.json(
        { error: "AI service is not configured" },
        { status: 503 }
      );
    }

    const data = await request.json().catch(() => null);

    if (!data) {
      return NextResponse.json({ error: "No data provided" }, { status: 400 });
    }

    const { profile = {}, date = "", language: lang = "en" } = data;
    const user_profile: UserProfile = profile ?? {};

    // Construct prompt based on user profile
    const profile_text = `
        Profile:
        - Daily Calorie Goal: ${user_profile.daily_calorie_goal || 2000} kcal
        - Protein Goal: ${user_profile.daily_protein_goal || 150}g
        - Carbs Goal: ${user_profile.daily_carbs_goal || 200}g
        - Fats Goal: ${user_profile.daily_fats_goal || 65}g
        - Dietary Restrictions: ${(
          user_profile.dietary_restrictions || []
        ).join(", ")}
        - Disliked Foods: ${(user_profile.disliked_foods || []).join(", ")}
        - Goal: ${user_profile.goal_type || "maintenance"}
        `;

    let prompt: string;

    if (lang === "zh") {
      prompt = `你是一位专业的营养师。请根据以下用户档案，为 ${date} 制定一份**完全不同且富有创意**的每日膳食计划。
            
            ${profile_text}

            请生成一份结构化的膳食计划，包含早餐、午餐、晚餐和加餐（可选）。
            
            **关键要求：**
            1. **多样性**：请确保今天的餐食组合具有独特性，不要使用千篇一律的通用食谱。
            2. **避免重复**：如果这是一次重新生成，请尝试提供与常规建议完全不同的选择。
            
            输出必须是严格的 JSON 格式，如下所示：
            {
                "date": "YYYY-MM-DD",
                "summary": "通过一两句话总结今天的计划（中文），强调其特色",
                "total_nutrition": {
                    "calories": 总卡路里,
                    "protein": 总蛋白质(g),
                    "carbs": 总碳水(g),
                    "fats": 总脂肪(g)
                },
                "meals": [
                    {
                        "type": "早餐",
                        "name": "创意餐食名称",
                        "description": "简短描述",
                        "items": ["食物1", "食物2"],
                        "nutrition": {
                            "calories": int,
                            "protein": int,
                            "carbs": int,
                            "fats": int
                        },
                        "tips": "烹饪或食用建议"
                    },
                    // ... 其他餐食 (午餐, 晚餐, 加餐)
                ]
            }
            
            只输出 JSON。不要输出其他文本。
            `;
    } else {
      prompt = `You are a professional nutritionist. Please create a **unique and creative** daily meal plan for ${date} based on the following user profile.

            ${profile_text}

            Generate a structured daily meal plan including Breakfast, Lunch, Dinner, and optionally Snacks.

            **Key Requirements:**
            1. **Variety**: Ensure the meals are distinct and interesting. Do not output generic default plans.
            2. **Uniqueness**: Try to suggest meals that are different from typical automated suggestions.

            The output must be in strict JSON format as follows:
            {
                "date": "YYYY-MM-DD",
                "summary": "A brief 1-2 sentence summary of the day's unique plan",
                "total_nutrition": {
                    "calories": total_calories_int,
                    "protein": total_protein_g,
                    "carbs": total_carbs_g,
                    "fats": total_fats_g
                },
                "meals": [
                    {
                        "type": "Breakfast",
                        "name": "Creative Meal Name",
                        "description": "Short description",
                        "items": ["Item 1", "Item 2"],
                        "nutrition": {
                            "calories": int,
                            "protein": int,
                            "carbs": int,
                            "fats": int
                        },
                        "tips": "Preparation or eating tip"
                    },
                    // ... other meals (Lunch, Dinner, Snack)
                ]
            }

            Output ONLY valid JSON. No markdown formatting or other text.
            `;
    }

    const response = await openRouter.chat.completions.create({
      ...openRouterTextOptions,
      messages: [{ role: "user", content: prompt }],
      response_format: { type: "json_object" },
      temperature: 0.85,
      max_tokens: 2048,
      stream: false,
    });

    const resultText = response.choices?.[0]?.message?.content ?? "";
    const startIndex = resultText.indexOf("{");
    const endIndex = resultText.lastIndexOf("}");
    let result: unknown;
    try {
      result = JSON.parse(resultText.slice(startIndex, endIndex + 1));
    } catch {
      console.error("Meal planner returned invalid JSON", { generationId: response.id });
      return NextResponse.json({ error: "Invalid meal plan from AI" }, { status: 502 });
    }

    const parsed = mealPlanSchema.safeParse(result);
    if (!parsed.success) {
      console.error("Meal planner returned an invalid plan", { generationId: response.id });
      return NextResponse.json(
        { error: "Invalid meal plan from AI" },
        { status: 502 }
      );
    }

    const meals = await Promise.all(parsed.data.meals.map(async (meal) => {
      const photo = UNSPLASH_ACCESS_KEY
        ? await getUnsplashFoodImage(meal.name, meal.items, meal.type)
        : null;
      return { ...meal, image_url: photo || getPlaceholderImage(meal.type) };
    }));

    return NextResponse.json({
      success: true,
      plan: { ...parsed.data, date: date || parsed.data.date, meals },
    });
  } catch (error) {
    console.error("Error in meal planner API:", error);
    return NextResponse.json(
      { error: "Meal planner request failed" },
      { status: error instanceof RateLimitError ? 429 : 502 }
    );
  }
}
