# KOHLER Customer Service Conversations — Synthetic Dataset

## Contents
- `kohler_customer_service_conversations.jsonl`: 5,000 multi-turn conversation records; nested turn structure.
- `kohler_customer_service_conversations.csv`: flat version with conversation turns joined into `conversation_text`.
- `data_dictionary.json`: field definitions and category values.

## Coverage
- Product families: faucets, kitchen faucets, toilets, intelligent toilets, cleansing/bidet seats, showers, valves, sinks, baths, vanities, bath fans, ice baths.
- Case themes: warranty, troubleshooting, order status, delivery status, returns/damage, parts and product registration.
- Languages: English, Hindi, and mixed Hindi-English.
- Each record includes intent, sentiment, priority, case status, escalation flag, summary, and resolution label.

## Important limitations
This is a **synthetic, AI-generated training dataset**, not a collection of real KOHLER customer conversations. It contains no actual customer PII, live order IDs, live tracking numbers, verified claims, or actual support outcomes. Order and delivery conversations deliberately state that live systems cannot be accessed in the sample.
Warranty terms and troubleshooting procedures vary by product, model, country, purchase channel, and date. The conversations avoid asserting a universal warranty duration or guaranteeing claim eligibility. Use official, current, market-specific KOHLER documents as the source of truth for RAG and agent responses.

## Suggested use
- Intent classification: `primary_category`, `intent`
- Sentiment / urgency classification: `sentiment`, `priority`
- Escalation prediction: `escalation_recommended`
- Conversation summarization: `conversation` -> `agent_summary`
- Resolution prediction: `resolution`
- Multilingual support evaluation: `language`
- RAG evaluation: pair the conversations with separately curated official manuals, warranty terms, installation guides, order policies, and service-part documentation.

## Recommended next step
For production-quality evaluation, create a separate gold set reviewed by KOHLER product/support SMEs. Include approved answers, source document IDs, country, model number, policy effective date, and an explicit `answerable / needs_escalation` label.
