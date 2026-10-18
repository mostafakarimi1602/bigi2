package com.example.ui.screens

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ElectricBolt
import androidx.compose.material.icons.filled.LocalFireDepartment
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Restore
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.WorkspacePremium
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.ui.theme.AiBubbleDark
import com.example.ui.theme.BorderNavy
import com.example.ui.theme.CyberCyan
import com.example.ui.theme.DeepSpaceNavy
import com.example.ui.theme.ErrorRed
import com.example.ui.theme.NeonIndigo
import com.example.ui.theme.SuccessGreen
import com.example.ui.theme.TextPrimaryDark
import com.example.ui.theme.TextSecondaryDark
import com.example.ui.theme.WarningAmber
import com.example.ui.viewmodel.SubscriptionUiStatus
import com.example.ui.viewmodel.SubscriptionViewModel

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SubscriptionScreen(
    viewModel: SubscriptionViewModel,
    onNavigateBack: () -> Unit
) {
    val uiState by viewModel.uiState.collectAsState()

    // Activity launcher for Myket in-app purchase PendingIntent
    val purchaseLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartIntentSenderForResult()
    ) { result ->
        viewModel.handlePurchaseResult(result.resultCode, result.data)
    }

    // Observe launch purchase events
    LaunchedEffect(Unit) {
        viewModel.launchPurchaseIntent.collect { pendingIntent ->
            try {
                val request = IntentSenderRequest.Builder(pendingIntent.intentSender).build()
                purchaseLauncher.launch(request)
            } catch (e: Exception) {
                viewModel.onPurchaseLaunchFailed(e.message ?: "عدم امکان باز کردن پنجره پرداخت مایکت")
            }
        }
    }

    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
        Scaffold(
            modifier = Modifier.fillMaxSize(),
            containerColor = DeepSpaceNavy,
            topBar = {
                TopAppBar(
                    title = {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(
                                imageVector = Icons.Default.WorkspacePremium,
                                contentDescription = null,
                                tint = CyberCyan,
                                modifier = Modifier.size(24.dp)
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(
                                text = "خرید اشتراک ویژه BIGI GPT",
                                color = TextPrimaryDark,
                                fontSize = 18.sp,
                                fontWeight = FontWeight.Bold
                            )
                        }
                    },
                    navigationIcon = {
                        IconButton(
                            onClick = onNavigateBack,
                            modifier = Modifier.testTag("subscription_back_button")
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                                contentDescription = "بازگشت",
                                tint = TextPrimaryDark
                            )
                        }
                    },
                    colors = TopAppBarDefaults.topAppBarColors(containerColor = DeepSpaceNavy)
                )
            }
        ) { innerPadding ->
            val scrollState = rememberScrollState()

            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(innerPadding)
                    .padding(horizontal = 16.dp)
                    .verticalScroll(scrollState),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Spacer(modifier = Modifier.height(8.dp))

                // Hero Subtitle
                Text(
                    text = "با اشتراک ویژه، محدودیت‌های استفاده را بردارید و از بالاترین سرعت و دقت هوش مصنوعی لذت ببرید.",
                    color = TextSecondaryDark,
                    fontSize = 13.sp,
                    lineHeight = 20.sp,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.padding(horizontal = 12.dp)
                )

                Spacer(modifier = Modifier.height(16.dp))

                // Feedback/Status message banner
                AnimatedVisibility(
                    visible = uiState.feedbackMessage != null || uiState.uiStatus !is SubscriptionUiStatus.Idle,
                    enter = fadeIn(),
                    exit = fadeOut()
                ) {
                    FeedbackBanner(
                        uiStatus = uiState.uiStatus,
                        customMessage = uiState.feedbackMessage,
                        onDismiss = { viewModel.clearFeedbackMessage() }
                    )
                }

                Spacer(modifier = Modifier.height(12.dp))

                // Current Subscription Status Card
                CurrentStatusCard(
                    isPremium = uiState.isPremium,
                    currentPlan = uiState.currentPlan,
                    expireDate = uiState.expireDate,
                    chatRemaining = uiState.chatRemaining,
                    imageAnalysisRemaining = uiState.imageAnalysisRemaining,
                    imageGenerationRemaining = uiState.imageGenerationRemaining
                )

                Spacer(modifier = Modifier.height(16.dp))

                // Friday Discount Campaign Banner (if active)
                val currentCampaign = uiState.campaign
                if (currentCampaign != null && currentCampaign.active) {
                    FridayCampaignBanner(
                        title = currentCampaign.title ?: "تخفیف ویژه جمعه",
                        description = currentCampaign.description ?: "",
                        discountPercent = currentCampaign.discountPercent,
                        countdown = uiState.countdownText
                    )
                    Spacer(modifier = Modifier.height(16.dp))
                }

                // Yearly Plan (BUY_YEARS) - Best Value & VIP Elite (Gold / Amber Theme)
                YearlyPlanCard(
                    price = uiState.yearSku?.price ?: "استعلام قیمت از مایکت...",
                    isCurrentPlan = uiState.currentPlan == "BUY_YEARS",
                    isAnyPurchaseInProgress = uiState.isPurchaseInProgress,
                    isLoadingThisPlan = uiState.isPurchaseInProgress && uiState.purchaseLoadingPlanId == "BUY_YEARS",
                    loadingStepText = if (uiState.purchaseLoadingPlanId == "BUY_YEARS") uiState.purchaseStepText else null,
                    onBuyClick = { viewModel.startPurchase("BUY_YEARS") }
                )

                Spacer(modifier = Modifier.height(16.dp))

                // Monthly Plan (BUY_MONTH) - VIP Electric (Neon Violet / Purple Theme)
                MonthlyPlanCard(
                    price = uiState.monthSku?.price ?: "استعلام قیمت از مایکت...",
                    isCurrentPlan = uiState.currentPlan == "BUY_MONTH",
                    isAnyPurchaseInProgress = uiState.isPurchaseInProgress,
                    isLoadingThisPlan = uiState.isPurchaseInProgress && uiState.purchaseLoadingPlanId == "BUY_MONTH",
                    loadingStepText = if (uiState.purchaseLoadingPlanId == "BUY_MONTH") uiState.purchaseStepText else null,
                    onBuyClick = { viewModel.startPurchase("BUY_MONTH") }
                )

                Spacer(modifier = Modifier.height(16.dp))

                // Free Plan (FREE) - Base Tier with soft subtle animated pulse shimmer
                FreePlanCard(
                    isCurrentPlan = uiState.currentPlan != "BUY_MONTH" && uiState.currentPlan != "BUY_YEARS",
                    chatRemaining = uiState.chatRemaining,
                    imageAnalysisRemaining = uiState.imageAnalysisRemaining,
                    imageGenerationRemaining = uiState.imageGenerationRemaining
                )

                Spacer(modifier = Modifier.height(20.dp))

                // Section 9: Redeem Code Card (کد هدیه)
                GiftCodeCard(
                    giftCodeInput = uiState.giftCodeInput,
                    onGiftCodeChange = { viewModel.onGiftCodeChange(it) },
                    onApplyClick = { viewModel.redeemGiftCode() },
                    isRedeeming = uiState.isRedeemingCode,
                    successMessage = uiState.redeemSuccessMessage,
                    errorMessage = uiState.redeemErrorMessage
                )

                Spacer(modifier = Modifier.height(20.dp))

                // Restore Purchases Button
                OutlinedButton(
                    onClick = { viewModel.restorePurchases() },
                    enabled = !uiState.isPurchaseInProgress,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp)
                        .testTag("restore_purchases_button"),
                    shape = RoundedCornerShape(12.dp),
                    border = BorderStroke(1.dp, BorderNavy),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = TextPrimaryDark)
                ) {
                    Icon(
                        imageVector = Icons.Default.Restore,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                        tint = CyberCyan
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = "بازیابی خریدها (Restore Purchases)",
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium
                    )
                }

                Spacer(modifier = Modifier.height(28.dp))
            }
        }
    }
}

@Composable
private fun CurrentStatusCard(
    isPremium: Boolean,
    currentPlan: String,
    expireDate: String?,
    chatRemaining: Int,
    imageAnalysisRemaining: Int,
    imageGenerationRemaining: Int
) {
    val infiniteTransition = rememberInfiniteTransition(label = "status_free_pulse")
    val freePulseAlpha by infiniteTransition.animateFloat(
        initialValue = 0.45f,
        targetValue = 0.9f,
        animationSpec = infiniteRepeatable(
            animation = tween(2200),
            repeatMode = RepeatMode.Reverse
        ),
        label = "status_pulse_alpha"
    )

    val (cardBg, cardBorder, iconVector, iconTint, badgeText, badgeColor, planTitle, planSubtitle) = when (currentPlan) {
        "BUY_YEARS" -> {
            val goldColor = Color(0xFFF59E0B)
            val goldLight = Color(0xFFFDE047)
            Tuple8(
                Color(0xFF261803),
                BorderStroke(1.8.dp, goldColor),
                Icons.Default.WorkspacePremium,
                goldLight,
                "VIP YEARLY 👑",
                goldLight,
                "اشتراک فعال سالانه",
                "پلن طلایی BIGI GPT - دسترسی نامحدود 1 ساله"
            )
        }
        "BUY_MONTH" -> {
            val violetColor = Color(0xFFA855F7)
            val violetLight = Color(0xFFD8B4FE)
            Tuple8(
                Color(0xFF1E0E36),
                BorderStroke(1.5.dp, violetColor),
                Icons.Default.ElectricBolt,
                violetLight,
                "VIP MONTHLY ⚡",
                violetLight,
                "اشتراک فعال ماهانه",
                "پلن الکتریک BIGI GPT - دسترسی نامحدود 30 روزه"
            )
        }
        else -> {
            val tealColor = Color(0xFF14B8A6)
            val tealLight = Color(0xFF2DD4BF)
            Tuple8(
                Color(0xFF0F172A),
                BorderStroke(1.2.dp, tealColor.copy(alpha = freePulseAlpha)),
                Icons.Default.AutoAwesome,
                tealLight,
                "FREE",
                tealLight,
                "اشتراک رایگان (پایه)",
                "سهمیه روزانه با ریست خودکار شبانه"
            )
        }
    }

    Card(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("subscription_current_status_card"),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = cardBg),
        border = cardBorder
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        modifier = Modifier
                            .size(40.dp)
                            .clip(CircleShape)
                            .background(iconTint.copy(alpha = 0.18f)),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = iconVector,
                            contentDescription = null,
                            tint = iconTint,
                            modifier = Modifier.size(22.dp)
                        )
                    }
                    Spacer(modifier = Modifier.width(12.dp))
                    Column {
                        Text(
                            text = planTitle,
                            color = TextPrimaryDark,
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Bold
                        )
                        Text(
                            text = planSubtitle,
                            color = TextSecondaryDark,
                            fontSize = 12.sp
                        )
                    }
                }

                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = badgeColor.copy(alpha = 0.15f),
                    border = BorderStroke(1.dp, badgeColor.copy(alpha = 0.5f))
                ) {
                    Text(
                        text = badgeText,
                        color = badgeColor,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
                    )
                }
            }

            Spacer(modifier = Modifier.height(14.dp))

            if (isPremium && expireDate != null) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        imageVector = Icons.Default.Schedule,
                        contentDescription = null,
                        tint = iconTint,
                        modifier = Modifier.size(15.dp)
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = "تاریخ انقضا: ${formatDate(expireDate)}",
                        color = TextPrimaryDark,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium
                    )
                }
            } else {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceAround
                ) {
                    UsagePill(label = "پیام‌های باقی‌مانده", count = "$chatRemaining / 100")
                    UsagePill(label = "تحلیل تصویر باقی‌مانده", count = "$imageAnalysisRemaining / 8")
                    UsagePill(label = "تولید تصویر باقی‌مانده", count = "$imageGenerationRemaining / 8")
                }
            }
        }
    }
}

private data class Tuple8<A, B, C, D, E, F, G, H>(
    val a: A, val b: B, val c: C, val d: D, val e: E, val f: F, val g: G, val h: H
)

@Composable
private fun UsagePill(label: String, count: String) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(text = label, color = TextSecondaryDark, fontSize = 11.sp)
        Spacer(modifier = Modifier.height(2.dp))
        Text(text = count, color = TextPrimaryDark, fontSize = 13.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun FridayCampaignBanner(
    title: String,
    description: String,
    discountPercent: Int,
    countdown: String?
) {
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("friday_campaign_banner"),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = Color(0xFF7F1D1D).copy(alpha = 0.4f)),
        border = BorderStroke(1.5.dp, ErrorRed.copy(alpha = 0.6f))
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        imageVector = Icons.Default.LocalFireDepartment,
                        contentDescription = null,
                        tint = Color(0xFFF87171),
                        modifier = Modifier.size(24.dp)
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = title,
                        color = Color(0xFFFECACA),
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Bold
                    )
                }

                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = ErrorRed
                ) {
                    Text(
                        text = "$discountPercent٪ تخفیف",
                        color = Color.White,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
                    )
                }
            }

            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = description,
                color = Color(0xFFFCA5A5),
                fontSize = 12.sp,
                lineHeight = 18.sp
            )

            if (!countdown.isNullOrBlank()) {
                Spacer(modifier = Modifier.height(10.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        imageVector = Icons.Default.Schedule,
                        contentDescription = null,
                        tint = Color(0xFFFECACA),
                        modifier = Modifier.size(14.dp)
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = "زمان باقیمانده: $countdown",
                        color = Color(0xFFFECACA),
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold
                    )
                }
            }
        }
    }
}

@Composable
private fun YearlyPlanCard(
    price: String,
    isCurrentPlan: Boolean,
    isAnyPurchaseInProgress: Boolean,
    isLoadingThisPlan: Boolean,
    loadingStepText: String?,
    onBuyClick: () -> Unit
) {
    val goldBorder = Color(0xFFF59E0B)
    val goldLight = Color(0xFFFDE047)
    val goldBadgeBg = Color(0xFFB45309)

    Card(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("plan_card_BUY_YEARS"),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = Color(0xFF261803)),
        border = BorderStroke(if (isCurrentPlan) 2.2.dp else 1.8.dp, goldBorder)
    ) {
        Column(modifier = Modifier.padding(18.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        modifier = Modifier
                            .size(38.dp)
                            .clip(CircleShape)
                            .background(goldBadgeBg.copy(alpha = 0.35f)),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = Icons.Default.WorkspacePremium,
                            contentDescription = null,
                            tint = goldLight,
                            modifier = Modifier.size(22.dp)
                        )
                    }
                    Spacer(modifier = Modifier.width(10.dp))
                    Column {
                        Text(
                            text = "اشتراک سالانه (VIP ELITE)",
                            color = TextPrimaryDark,
                            fontSize = 17.sp,
                            fontWeight = FontWeight.Bold
                        )
                        Text(
                            text = "12 ماه دسترسی کامل و نامحدود (1 سال)",
                            color = TextSecondaryDark,
                            fontSize = 12.sp
                        )
                    }
                }

                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = goldBadgeBg,
                    border = BorderStroke(1.dp, goldLight.copy(alpha = 0.6f))
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.Star,
                            contentDescription = null,
                            tint = goldLight,
                            modifier = Modifier.size(12.dp)
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(
                            text = "بصرفه‌ترین پیشنهاد",
                            color = Color.White,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(12.dp))

            // Price section
            Row(verticalAlignment = Alignment.Bottom) {
                Text(
                    text = price,
                    color = goldLight,
                    fontSize = 20.sp,
                    fontWeight = FontWeight.Bold
                )
            }

            Spacer(modifier = Modifier.height(14.dp))

            // Features list
            val features = listOf(
                "تمام امکانات ویژه برای 1 سال کامل بدون وقفه",
                "بیشترین صرفه‌جویی اقتصادی نسبت به خرید ماهانه",
                "پیام متنی و تحلیل تصویر کاملاً نامحدود",
                "دسترسی زودهنگام به قابلیت‌ها و مدل‌های جدید",
                "اولویت فوق‌العاده در پردازش سرور و پاسخ‌دهی"
            )
            features.forEach { feature ->
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.padding(vertical = 4.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.CheckCircle,
                        contentDescription = null,
                        tint = goldLight,
                        modifier = Modifier.size(16.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = feature,
                        color = TextPrimaryDark.copy(alpha = 0.9f),
                        fontSize = 12.sp
                    )
                }
            }

            Spacer(modifier = Modifier.height(16.dp))

            if (isCurrentPlan) {
                Button(
                    onClick = {},
                    enabled = false,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp),
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(
                        disabledContainerColor = goldBadgeBg.copy(alpha = 0.3f),
                        disabledContentColor = goldLight
                    )
                ) {
                    Icon(
                        imageVector = Icons.Default.CheckCircle,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(text = "طرح فعال شما (سالانه)", fontWeight = FontWeight.Bold)
                }
            } else {
                Button(
                    onClick = onBuyClick,
                    enabled = !isAnyPurchaseInProgress,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp)
                        .testTag("buy_button_BUY_YEARS"),
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = goldBorder,
                        contentColor = Color(0xFF1E1B4B),
                        disabledContainerColor = goldBadgeBg.copy(alpha = 0.5f),
                        disabledContentColor = Color.White.copy(alpha = 0.7f)
                    )
                ) {
                    if (isLoadingThisPlan) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(18.dp),
                            color = Color(0xFF1E1B4B),
                            strokeWidth = 2.dp
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(
                            text = loadingStepText ?: "در حال اتصال به مایکت...",
                            fontWeight = FontWeight.Bold,
                            fontSize = 13.sp
                        )
                    } else {
                        Icon(
                            imageVector = Icons.Default.WorkspacePremium,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(
                            text = "خرید اشتراک سالانه در مایکت",
                            fontWeight = FontWeight.Bold,
                            fontSize = 14.sp
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun MonthlyPlanCard(
    price: String,
    isCurrentPlan: Boolean,
    isAnyPurchaseInProgress: Boolean,
    isLoadingThisPlan: Boolean,
    loadingStepText: String?,
    onBuyClick: () -> Unit
) {
    val violetBorder = Color(0xFFA855F7)
    val violetLight = Color(0xFFD8B4FE)
    val violetBadgeBg = Color(0xFF7C3AED)

    Card(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("plan_card_BUY_MONTH"),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = Color(0xFF1E0E36)),
        border = BorderStroke(if (isCurrentPlan) 2.dp else 1.5.dp, violetBorder)
    ) {
        Column(modifier = Modifier.padding(18.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        modifier = Modifier
                            .size(38.dp)
                            .clip(CircleShape)
                            .background(violetBadgeBg.copy(alpha = 0.35f)),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = Icons.Default.ElectricBolt,
                            contentDescription = null,
                            tint = violetLight,
                            modifier = Modifier.size(22.dp)
                        )
                    }
                    Spacer(modifier = Modifier.width(10.dp))
                    Column {
                        Text(
                            text = "اشتراک ماهانه VIP",
                            color = TextPrimaryDark,
                            fontSize = 17.sp,
                            fontWeight = FontWeight.Bold
                        )
                        Text(
                            text = "1 ماه دسترسی نامحدود به کلیه امکانات",
                            color = TextSecondaryDark,
                            fontSize = 12.sp
                        )
                    }
                }

                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = violetBadgeBg,
                    border = BorderStroke(1.dp, violetLight.copy(alpha = 0.6f))
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.ElectricBolt,
                            contentDescription = null,
                            tint = violetLight,
                            modifier = Modifier.size(12.dp)
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(
                            text = "VIP ماهانه",
                            color = Color.White,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(12.dp))

            // Price section
            Row(verticalAlignment = Alignment.Bottom) {
                Text(
                    text = price,
                    color = violetLight,
                    fontSize = 20.sp,
                    fontWeight = FontWeight.Bold
                )
            }

            Spacer(modifier = Modifier.height(14.dp))

            // Features list
            val features = listOf(
                "پیام متنی کاملاً نامحدود بدون سقف روزانه",
                "تحلیل نامحدود تصاویر با هوش مصنوعی",
                "اولویت بالا در صف پردازش هوش مصنوعی",
                "پاسخ‌دهی با بالاترین سرعت و دقت",
                "بدون تبلیغات و محدودیت زمانی"
            )
            features.forEach { feature ->
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.padding(vertical = 4.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.CheckCircle,
                        contentDescription = null,
                        tint = violetLight,
                        modifier = Modifier.size(16.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = feature,
                        color = TextPrimaryDark.copy(alpha = 0.9f),
                        fontSize = 12.sp
                    )
                }
            }

            Spacer(modifier = Modifier.height(16.dp))

            if (isCurrentPlan) {
                Button(
                    onClick = {},
                    enabled = false,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp),
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(
                        disabledContainerColor = violetBadgeBg.copy(alpha = 0.3f),
                        disabledContentColor = violetLight
                    )
                ) {
                    Icon(
                        imageVector = Icons.Default.CheckCircle,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(text = "طرح فعال شما (ماهانه)", fontWeight = FontWeight.Bold)
                }
            } else {
                Button(
                    onClick = onBuyClick,
                    enabled = !isAnyPurchaseInProgress,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp)
                        .testTag("buy_button_BUY_MONTH"),
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = violetBadgeBg,
                        contentColor = Color.White,
                        disabledContainerColor = violetBadgeBg.copy(alpha = 0.5f),
                        disabledContentColor = Color.White.copy(alpha = 0.7f)
                    )
                ) {
                    if (isLoadingThisPlan) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(18.dp),
                            color = Color.White,
                            strokeWidth = 2.dp
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(
                            text = loadingStepText ?: "در حال اتصال به مایکت...",
                            fontWeight = FontWeight.Bold,
                            fontSize = 13.sp
                        )
                    } else {
                        Icon(
                            imageVector = Icons.Default.ElectricBolt,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(
                            text = "خرید اشتراک ماهانه در مایکت",
                            fontWeight = FontWeight.Bold,
                            fontSize = 14.sp
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun FreePlanCard(
    isCurrentPlan: Boolean,
    chatRemaining: Int,
    imageAnalysisRemaining: Int,
    imageGenerationRemaining: Int
) {
    val infiniteTransition = rememberInfiniteTransition(label = "free_pulse")
    val pulseAlpha by infiniteTransition.animateFloat(
        initialValue = 0.45f,
        targetValue = 0.9f,
        animationSpec = infiniteRepeatable(
            animation = tween(2200),
            repeatMode = RepeatMode.Reverse
        ),
        label = "free_pulse_alpha"
    )

    val tealBorder = Color(0xFF14B8A6)
    val tealLight = Color(0xFF2DD4BF)
    val tealBadgeBg = Color(0xFF0D9488)

    Card(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("plan_card_free"),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = Color(0xFF0F172A)),
        border = BorderStroke(
            1.2.dp,
            if (isCurrentPlan) tealBorder.copy(alpha = pulseAlpha) else BorderNavy
        )
    ) {
        Column(modifier = Modifier.padding(18.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        modifier = Modifier
                            .size(38.dp)
                            .clip(CircleShape)
                            .background(tealBadgeBg.copy(alpha = 0.25f)),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = Icons.Default.AutoAwesome,
                            contentDescription = null,
                            tint = tealLight,
                            modifier = Modifier.size(20.dp)
                        )
                    }
                    Spacer(modifier = Modifier.width(10.dp))
                    Column {
                        Text(
                            text = "پلن پایه رایگان (FREE)",
                            color = TextPrimaryDark,
                            fontSize = 17.sp,
                            fontWeight = FontWeight.Bold
                        )
                        Text(
                            text = "سهمیه روزانه با ریست خودکار شبانه",
                            color = TextSecondaryDark,
                            fontSize = 12.sp
                        )
                    }
                }

                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = tealBadgeBg.copy(alpha = 0.2f),
                    border = BorderStroke(1.dp, tealLight.copy(alpha = pulseAlpha))
                ) {
                    Text(
                        text = "FREE",
                        color = tealLight,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
                    )
                }
            }

            Spacer(modifier = Modifier.height(12.dp))

            // Price section
            Row(verticalAlignment = Alignment.Bottom) {
                Text(
                    text = "رایگان",
                    color = tealLight,
                    fontSize = 20.sp,
                    fontWeight = FontWeight.Bold
                )
                Spacer(modifier = Modifier.width(6.dp))
                Text(
                    text = "(همیشگی)",
                    color = TextSecondaryDark,
                    fontSize = 12.sp
                )
            }

            Spacer(modifier = Modifier.height(14.dp))

            // Features list per Section 5
            val freeFeatures = listOf(
                "100 پیام متنی در هر 24 ساعت",
                "8 تحلیل تصویر با هوش مصنوعی در هر 24 ساعت",
                "8 تولید تصویر با هوش مصنوعی در هر 24 ساعت",
                "ریست خودکار سهمیه در هر 24 ساعت",
                "دسترسی به سرعت استاندارد مدل هوش مصنوعی"
            )
            freeFeatures.forEach { feature ->
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.padding(vertical = 4.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.CheckCircle,
                        contentDescription = null,
                        tint = tealLight,
                        modifier = Modifier.size(16.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = feature,
                        color = TextPrimaryDark.copy(alpha = 0.85f),
                        fontSize = 12.sp
                    )
                }
            }
        }
    }
}

@Composable
private fun GiftCodeCard(
    giftCodeInput: String,
    onGiftCodeChange: (String) -> Unit,
    onApplyClick: () -> Unit,
    isRedeeming: Boolean,
    successMessage: String?,
    errorMessage: String?
) {
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("gift_code_card"),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = Color(0xFF0F1A2E)),
        border = BorderStroke(1.2.dp, Color(0xFF1E2D4A))
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(
                    modifier = Modifier
                        .size(36.dp)
                        .clip(CircleShape)
                        .background(CyberCyan.copy(alpha = 0.15f)),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = Icons.Default.Star,
                        contentDescription = "کد هدیه",
                        tint = CyberCyan,
                        modifier = Modifier.size(20.dp)
                    )
                }
                Spacer(modifier = Modifier.width(10.dp))
                Column {
                    Text(
                        text = "کد هدیه",
                        color = Color.White,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Bold
                    )
                    Text(
                        text = "کد تخفیف یا اشتراک ویژه خود را وارد و فعال کنید",
                        color = TextSecondaryDark,
                        fontSize = 12.sp
                    )
                }
            }

            Spacer(modifier = Modifier.height(14.dp))

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                OutlinedTextField(
                    value = giftCodeInput,
                    onValueChange = onGiftCodeChange,
                    modifier = Modifier
                        .weight(1f)
                        .height(52.dp)
                        .testTag("gift_code_input"),
                    placeholder = {
                        Text(
                            text = "مثال: BIGI2026",
                            color = TextSecondaryDark,
                            fontSize = 13.sp
                        )
                    },
                    singleLine = true,
                    shape = RoundedCornerShape(12.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = DeepSpaceNavy,
                        unfocusedContainerColor = DeepSpaceNavy,
                        focusedBorderColor = CyberCyan,
                        unfocusedBorderColor = Color(0xFF1E293B),
                        focusedTextColor = Color.White,
                        unfocusedTextColor = Color.White
                    )
                )

                Spacer(modifier = Modifier.width(10.dp))

                Button(
                    onClick = onApplyClick,
                    enabled = !isRedeeming && giftCodeInput.isNotBlank(),
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = CyberCyan,
                        contentColor = Color(0xFF030712)
                    ),
                    modifier = Modifier
                        .height(52.dp)
                        .testTag("apply_gift_code_button")
                ) {
                    if (isRedeeming) {
                        CircularProgressIndicator(
                            color = Color(0xFF030712),
                            modifier = Modifier.size(18.dp),
                            strokeWidth = 2.dp
                        )
                    } else {
                        Text(
                            text = "اعمال کد",
                            fontWeight = FontWeight.Bold,
                            fontSize = 13.5.sp
                        )
                    }
                }
            }

            if (!successMessage.isNullOrBlank()) {
                Spacer(modifier = Modifier.height(10.dp))
                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = Color(0xFF10B981).copy(alpha = 0.15f),
                    border = BorderStroke(1.dp, Color(0xFF10B981).copy(alpha = 0.4f)),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(
                        text = "✅ $successMessage",
                        color = Color(0xFF34D399),
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)
                    )
                }
            }

            if (!errorMessage.isNullOrBlank()) {
                Spacer(modifier = Modifier.height(10.dp))
                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = ErrorRed.copy(alpha = 0.15f),
                    border = BorderStroke(1.dp, ErrorRed.copy(alpha = 0.4f)),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(
                        text = "❌ $errorMessage",
                        color = Color(0xFFFF9E9E),
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)
                    )
                }
            }
        }
    }
}

@Composable
private fun FeedbackBanner(
    uiStatus: SubscriptionUiStatus,
    customMessage: String?,
    onDismiss: () -> Unit
) {
    val (bgColor, textColor, text) = when (uiStatus) {
        is SubscriptionUiStatus.PurchasePending -> Triple(
            NeonIndigo.copy(alpha = 0.3f),
            CyberCyan,
            "در حال اتصال به مایکت برای پرداخت..."
        )
        is SubscriptionUiStatus.PurchaseSuccess -> Triple(
            SuccessGreen.copy(alpha = 0.25f),
            SuccessGreen,
            uiStatus.message
        )
        is SubscriptionUiStatus.PurchaseCancelled -> Triple(
            WarningAmber.copy(alpha = 0.25f),
            WarningAmber,
            uiStatus.message
        )
        is SubscriptionUiStatus.PurchaseFailed -> Triple(
            ErrorRed.copy(alpha = 0.25f),
            ErrorRed,
            uiStatus.message
        )
        is SubscriptionUiStatus.VerificationFailed -> Triple(
            ErrorRed.copy(alpha = 0.25f),
            ErrorRed,
            uiStatus.message
        )
        is SubscriptionUiStatus.NetworkError -> Triple(
            ErrorRed.copy(alpha = 0.25f),
            ErrorRed,
            uiStatus.message
        )
        is SubscriptionUiStatus.Loading -> Triple(
            BorderNavy,
            TextSecondaryDark,
            "در حال پردازش و استعلام از سرور..."
        )
        else -> Triple(
            BorderNavy,
            TextPrimaryDark,
            customMessage ?: ""
        )
    }

    if (text.isNotBlank()) {
        Card(
            modifier = Modifier
                .fillMaxWidth()
                .testTag("subscription_feedback_banner"),
            shape = RoundedCornerShape(12.dp),
            colors = CardDefaults.cardColors(containerColor = bgColor)
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = text,
                    color = textColor,
                    fontSize = 12.sp,
                    modifier = Modifier.weight(1f)
                )
                IconButton(onClick = onDismiss, modifier = Modifier.size(24.dp)) {
                    Icon(
                        imageVector = Icons.Default.Close,
                        contentDescription = "بستن",
                        tint = textColor,
                        modifier = Modifier.size(16.dp)
                    )
                }
            }
        }
    }
}

private fun formatDate(iso: String): String {
    return try {
        iso.substring(0, 10)
    } catch (_: Exception) {
        iso
    }
}
