package com.example.ui.screens

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.net.Uri
import android.widget.Toast
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ExitToApp
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.AddComment
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Chat
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Forum
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.SmartToy
import androidx.compose.material.icons.filled.WorkspacePremium
import androidx.compose.material3.AlertDialog
import com.example.util.ImageSaver
import com.example.util.LocalImageStorage
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.Scaffold
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.example.R
import com.example.data.model.ConversationItem
import com.example.data.model.MessageSender
import com.example.data.model.UiChatMessage
import com.example.ui.theme.AiBubbleDark
import com.example.ui.theme.CardNavy
import com.example.ui.theme.CyberCyan
import com.example.ui.theme.DeepSpaceNavy
import com.example.ui.theme.ErrorRed
import com.example.ui.theme.NeonIndigo
import com.example.ui.theme.TextPrimaryDark
import com.example.ui.theme.TextSecondaryDark
import com.example.ui.theme.UserBubbleDark
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone

@Composable
fun MainChatScreen(
    userName: String,
    messages: List<UiChatMessage>,
    inputText: String,
    attachedImageUri: Uri?,
    isSending: Boolean,
    isGeneratingImage: Boolean = false,
    errorMessage: String?,
    onInputTextChange: (String) -> Unit,
    onPromptSelected: (String) -> Unit = {},
    onImageSelected: (Uri?) -> Unit,
    onRemoveImage: () -> Unit,
    onSendMessage: () -> Unit,
    onGenerateImage: () -> Unit = {},
    onNewChat: () -> Unit,
    onOpenSubscription: () -> Unit = {},
    onLogout: () -> Unit,
    onDismissError: () -> Unit = {},
    conversations: List<ConversationItem> = emptyList(),
    isLoadingConversations: Boolean = false,
    activeConversationId: Int? = null,
    onSelectConversation: (ConversationItem) -> Unit = {},
    onDeleteConversation: (Int) -> Unit = {},
    onRefreshConversations: () -> Unit = {},
    chatRemaining: Int = 100,
    imageAnalysisRemaining: Int = 8,
    imageGenerationRemaining: Int = 8,
    imageRemaining: Int = 8,
    planName: String = "FREE",
    isSubscribed: Boolean = false,
    currentBaseUrl: String = "https://bigi-gpt.onrender.com/",
    onSaveBaseUrl: (String) -> Unit = {}
) {
    val listState = rememberLazyListState()
    val context = LocalContext.current
    val drawerState = rememberDrawerState(initialValue = DrawerValue.Closed)
    val scope = rememberCoroutineScope()

    var searchQuery by remember { mutableStateOf("") }

    val isPaid = !planName.equals("FREE", ignoreCase = true) || isSubscribed
    val isChatQuotaExhausted = !isPaid && chatRemaining <= 0
    val isImageAnalysisQuotaExhausted = !isPaid && imageAnalysisRemaining <= 0
    val isImageGenerationQuotaExhausted = !isPaid && imageGenerationRemaining <= 0
    val isImageQuotaExhausted = isImageAnalysisQuotaExhausted

    val quotaExhaustedMessage = "سهمیه شما تمام شده است لطفا به Pro ارتقا دهید."
    val lifecycleOwner = LocalLifecycleOwner.current
    var quotaTimerJob by remember { mutableStateOf<Job?>(null) }
    var quotaUpgradeNavigationPending by remember { mutableStateOf(false) }

    val cancelPendingQuotaTimer: () -> Unit = {
        quotaTimerJob?.cancel()
        quotaTimerJob = null
        quotaUpgradeNavigationPending = false
    }

    val handleQuotaExhaustion: () -> Unit = {
        if (!quotaUpgradeNavigationPending) {
            quotaUpgradeNavigationPending = true
            Toast.makeText(context, quotaExhaustedMessage, Toast.LENGTH_SHORT).show()
            quotaTimerJob?.cancel()
            quotaTimerJob = scope.launch {
                try {
                    delay(3000L)
                    if (lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
                        onOpenSubscription()
                    }
                } finally {
                    quotaUpgradeNavigationPending = false
                    quotaTimerJob = null
                }
            }
        }
    }

    // Automatically trigger the 3-second delayed upgrade flow when backend returns exact quotaExhausted error
    LaunchedEffect(errorMessage) {
        if (errorMessage == quotaExhaustedMessage) {
            handleQuotaExhaustion()
        }
    }

    // Cancel pending 3-second timer if screen/activity stops or leaves composition
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP || event == Lifecycle.Event.ON_DESTROY) {
                cancelPendingQuotaTimer()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            cancelPendingQuotaTimer()
        }
    }

    // Intercept back button to smoothly close the drawer if it is currently open
    BackHandler(enabled = drawerState.isOpen) {
        scope.launch { drawerState.close() }
    }

    // Photo picker launcher (Android Photo Picker - zero permission)
    val photoPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickVisualMedia()
    ) { uri: Uri? ->
        if (uri != null) {
            onImageSelected(uri)
        }
    }

    // Auto-scroll when new messages arrive
    LaunchedEffect(messages.size, isSending) {
        if (messages.isNotEmpty()) {
            listState.animateScrollToItem(messages.size - 1)
        }
    }

    // Wrap the entire screen with RTL layout direction so the drawer natively slides from Right to Left
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
        ModalNavigationDrawer(
            drawerState = drawerState,
            gesturesEnabled = true,
            drawerContent = {
                ModalDrawerSheet(
                    drawerContainerColor = Color(0xFF090F1D),
                    drawerContentColor = Color.White,
                    modifier = Modifier
                        .widthIn(max = 330.dp)
                        .fillMaxWidth(0.86f)
                        .fillMaxHeight()
                        .statusBarsPadding()
                        .navigationBarsPadding()
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(vertical = 12.dp)
                    ) {
                        // --- 1. Top Drawer Header: Logo, Title, Close Button ---
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Box(
                                    modifier = Modifier
                                        .size(34.dp)
                                        .clip(CircleShape)
                                        .border(1.5.dp, CyberCyan, CircleShape)
                                        .background(DeepSpaceNavy),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Image(
                                        painter = painterResource(id = R.drawable.bigi_gpt_logo),
                                        contentDescription = "BIGI GPT",
                                        modifier = Modifier.size(24.dp)
                                    )
                                }
                                Spacer(modifier = Modifier.width(10.dp))
                                Text(
                                    text = "BIGI GPT",
                                    fontSize = 17.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = Color.White
                                )
                            }

                            IconButton(
                                onClick = { scope.launch { drawerState.close() } },
                                modifier = Modifier.size(34.dp)
                            ) {
                                Icon(
                                    imageVector = Icons.Default.Close,
                                    contentDescription = "بستن منو",
                                    tint = TextSecondaryDark,
                                    modifier = Modifier.size(20.dp)
                                )
                            }
                        }

                        Spacer(modifier = Modifier.height(10.dp))

                        // --- 2. New Chat Button ---
                        Surface(
                            onClick = {
                                onNewChat()
                                scope.launch { drawerState.close() }
                            },
                            shape = RoundedCornerShape(12.dp),
                            color = CyberCyan.copy(alpha = 0.12f),
                            border = BorderStroke(1.2.dp, CyberCyan.copy(alpha = 0.6f)),
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp)
                                .testTag("new_chat_button")
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Icon(
                                    imageVector = Icons.Default.Add,
                                    contentDescription = null,
                                    tint = CyberCyan,
                                    modifier = Modifier.size(20.dp)
                                )
                                Spacer(modifier = Modifier.width(10.dp))
                                Text(
                                    text = "گفتگوی جدید",
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = CyberCyan
                                )
                            }
                        }

                        Spacer(modifier = Modifier.height(10.dp))

                        // --- 3. Search Bar ---
                        OutlinedTextField(
                            value = searchQuery,
                            onValueChange = { searchQuery = it },
                            placeholder = {
                                Text(
                                    text = "جستجوی گفتگو...",
                                    fontSize = 12.5.sp,
                                    color = TextSecondaryDark
                                )
                            },
                            leadingIcon = {
                                Icon(
                                    imageVector = Icons.Default.Search,
                                    contentDescription = "جستجو",
                                    tint = TextSecondaryDark,
                                    modifier = Modifier.size(18.dp)
                                )
                            },
                            trailingIcon = {
                                if (searchQuery.isNotBlank()) {
                                    IconButton(
                                        onClick = { searchQuery = "" },
                                        modifier = Modifier.size(24.dp)
                                    ) {
                                        Icon(
                                            imageVector = Icons.Default.Clear,
                                            contentDescription = "پاک کردن",
                                            tint = TextSecondaryDark,
                                            modifier = Modifier.size(16.dp)
                                        )
                                    }
                                }
                            },
                            singleLine = true,
                            shape = RoundedCornerShape(10.dp),
                            colors = OutlinedTextFieldDefaults.colors(
                                focusedContainerColor = Color(0xFF0F172A),
                                unfocusedContainerColor = Color(0xFF0F172A),
                                focusedBorderColor = CyberCyan.copy(alpha = 0.5f),
                                unfocusedBorderColor = Color(0xFF1E293B),
                                focusedTextColor = Color.White,
                                unfocusedTextColor = Color.White
                            ),
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp)
                                .height(48.dp)
                        )

                        Spacer(modifier = Modifier.height(8.dp))

                        // --- 4. History Conversation List (Grouped by Date) ---
                        val filteredConversations = remember(conversations, searchQuery) {
                            if (searchQuery.isBlank()) conversations
                            else conversations.filter {
                                it.effectiveTitle.contains(searchQuery.trim(), ignoreCase = true)
                            }
                        }

                        val groupedConversations = remember(filteredConversations) {
                            groupConversationsByDate(filteredConversations)
                        }

                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp)
                        ) {
                            if (isLoadingConversations) {
                                Box(
                                    modifier = Modifier.fillMaxSize(),
                                    contentAlignment = Alignment.Center
                                ) {
                                    CircularProgressIndicator(
                                        color = CyberCyan,
                                        modifier = Modifier.size(28.dp)
                                    )
                                }
                            } else if (filteredConversations.isEmpty()) {
                                Box(
                                    modifier = Modifier.fillMaxSize(),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Text(
                                        text = if (searchQuery.isNotBlank()) "موردی یافت نشد." else "هنوز گفتگویی ایجاد نشده است.",
                                        textAlign = TextAlign.Center,
                                        color = TextSecondaryDark,
                                        fontSize = 13.sp
                                    )
                                }
                            } else {
                                LazyColumn(
                                    modifier = Modifier.fillMaxSize(),
                                    verticalArrangement = Arrangement.spacedBy(4.dp)
                                ) {
                                    groupedConversations.forEach { (header, items) ->
                                        item {
                                            Text(
                                                text = header,
                                                fontSize = 11.5.sp,
                                                fontWeight = FontWeight.Bold,
                                                color = CyberCyan.copy(alpha = 0.85f),
                                                modifier = Modifier.padding(top = 10.dp, bottom = 4.dp, start = 4.dp)
                                            )
                                        }

                                        items(items, key = { it.effectiveId }) { conv ->
                                            val isSelected = conv.effectiveId == activeConversationId
                                            DrawerConversationRow(
                                                conversation = conv,
                                                isSelected = isSelected,
                                                onClick = {
                                                    onSelectConversation(conv)
                                                    scope.launch { drawerState.close() }
                                                },
                                                onDelete = { onDeleteConversation(conv.effectiveId) }
                                            )
                                        }
                                    }
                                }
                            }
                        }

                        HorizontalDivider(
                            color = Color(0xFF1E293B),
                            thickness = 1.dp,
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 6.dp)
                        )

                        // --- 5. Account & Dynamic Usage Counters (Source of Truth) ---
                        Card(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 4.dp),
                            shape = RoundedCornerShape(12.dp),
                            colors = CardDefaults.cardColors(containerColor = Color(0xFF0F1A2E)),
                            border = BorderStroke(1.dp, Color(0xFF1E2D4A))
                        ) {
                            Column(modifier = Modifier.padding(10.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Text(
                                        text = if (isSubscribed) "اشتراک فعال ($planName)" else "طرح رایگان",
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.Bold,
                                        color = if (isSubscribed) Color(0xFFFACC15) else Color.White
                                    )
                                    Surface(
                                        shape = RoundedCornerShape(6.dp),
                                        color = if (isSubscribed) Color(0xFFFACC15).copy(alpha = 0.2f) else CyberCyan.copy(alpha = 0.15f)
                                    ) {
                                        Text(
                                            text = if (isSubscribed) "PRO" else "FREE",
                                            fontSize = 10.sp,
                                            fontWeight = FontWeight.Bold,
                                            color = if (isSubscribed) Color(0xFFFACC15) else CyberCyan,
                                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                                        )
                                    }
                                }

                                Spacer(modifier = Modifier.height(8.dp))

                                // Chat remaining row
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Icon(
                                            imageVector = Icons.Default.Chat,
                                            contentDescription = "پیام‌های باقی‌مانده",
                                            tint = CyberCyan,
                                            modifier = Modifier.size(15.dp)
                                        )
                                        Spacer(modifier = Modifier.width(6.dp))
                                        Text(
                                            text = "پیام‌های باقی‌مانده",
                                            fontSize = 12.sp,
                                            color = TextSecondaryDark
                                        )
                                    }
                                    Text(
                                        text = if (isPaid) "نامحدود" else "$chatRemaining باقیمانده",
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.Bold,
                                        color = CyberCyan,
                                        modifier = Modifier.testTag("top_bar_remaining_chat_counter")
                                    )
                                }

                                Spacer(modifier = Modifier.height(6.dp))

                                // Image Analysis remaining row
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Icon(
                                            imageVector = Icons.Default.Image,
                                            contentDescription = "تحلیل تصاویر باقی‌مانده",
                                            tint = Color(0xFF38BDF8),
                                            modifier = Modifier.size(15.dp)
                                        )
                                        Spacer(modifier = Modifier.width(6.dp))
                                        Text(
                                            text = "تحلیل تصاویر باقی‌مانده",
                                            fontSize = 12.sp,
                                            color = TextSecondaryDark
                                        )
                                    }
                                    Text(
                                        text = if (isPaid) "نامحدود" else "$imageAnalysisRemaining باقیمانده",
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.Bold,
                                        color = Color(0xFF38BDF8),
                                        modifier = Modifier.testTag("top_bar_remaining_analysis_counter")
                                    )
                                }

                                Spacer(modifier = Modifier.height(6.dp))

                                // Image Generation remaining row
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Icon(
                                            imageVector = Icons.Default.AutoAwesome,
                                            contentDescription = "تولید تصاویر باقی‌مانده",
                                            tint = Color(0xFFFACC15),
                                            modifier = Modifier.size(15.dp)
                                        )
                                        Spacer(modifier = Modifier.width(6.dp))
                                        Text(
                                            text = "تولید تصاویر باقی‌مانده",
                                            fontSize = 12.sp,
                                            color = TextSecondaryDark
                                        )
                                    }
                                    Text(
                                        text = if (isPaid) "نامحدود" else "$imageGenerationRemaining باقیمانده",
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.Bold,
                                        color = Color(0xFFFACC15),
                                        modifier = Modifier.testTag("top_bar_remaining_generation_counter")
                                    )
                                }
                            }
                        }

                        // --- 6. Subscription Upgrade / Status Button ---
                        Surface(
                            onClick = {
                                onOpenSubscription()
                                scope.launch { drawerState.close() }
                            },
                            shape = RoundedCornerShape(10.dp),
                            color = Color(0xFFFACC15).copy(alpha = 0.12f),
                            border = BorderStroke(1.dp, Color(0xFFFACC15).copy(alpha = 0.45f)),
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 3.dp)
                                .testTag("open_subscription_button")
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Icon(
                                        imageVector = Icons.Default.WorkspacePremium,
                                        contentDescription = "اشتراک",
                                        tint = Color(0xFFFACC15),
                                        modifier = Modifier.size(17.dp)
                                    )
                                    Spacer(modifier = Modifier.width(8.dp))
                                    Text(
                                        text = if (isSubscribed) "مدیریت اشتراک BIGI GPT" else "ارتقا به اشتراک ویژه",
                                        fontSize = 12.5.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        color = Color(0xFFFACC15)
                                    )
                                }
                            }
                        }

                        // --- 7. Logout Footer ---
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 6.dp),
                            horizontalArrangement = Arrangement.End,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            TextButton(
                                onClick = {
                                    scope.launch { drawerState.close() }
                                    onLogout()
                                },
                                modifier = Modifier.testTag("logout_button")
                            ) {
                                Icon(
                                    imageVector = Icons.AutoMirrored.Filled.ExitToApp,
                                    contentDescription = "خروج",
                                    tint = ErrorRed.copy(alpha = 0.85f),
                                    modifier = Modifier.size(16.dp)
                                )
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(
                                    text = "خروج",
                                    fontSize = 12.sp,
                                    color = ErrorRed.copy(alpha = 0.85f)
                                )
                            }
                        }
                    }
                }
            }
        ) {
            // --- MAIN CHAT SCREEN CONTENT ---
            Scaffold(
                modifier = Modifier
                    .fillMaxSize()
                    .testTag("main_chat_screen"),
                containerColor = DeepSpaceNavy,
                contentWindowInsets = WindowInsets.statusBars,
                topBar = {
                    // 1. Minimal Modern Header (No bulky counters, no model labels)
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        color = Color(0xFF0F172A),
                        tonalElevation = 2.dp
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 12.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            // Right side in RTL: Menu Button to open Drawer
                            IconButton(
                                onClick = {
                                    onRefreshConversations()
                                    scope.launch { drawerState.open() }
                                },
                                modifier = Modifier.testTag("conversations_history_button")
                            ) {
                                Icon(
                                    imageVector = Icons.Default.Menu,
                                    contentDescription = "منوی گفتگوها و حساب",
                                    tint = Color.White,
                                    modifier = Modifier.size(24.dp)
                                )
                            }

                            // Center: Short Clean Title
                            val currentTitle = conversations.find { it.effectiveId == activeConversationId }?.effectiveTitle?.take(22)
                                ?: "BIGI GPT"

                            Text(
                                text = currentTitle,
                                fontSize = 16.5.sp,
                                fontWeight = FontWeight.Bold,
                                color = Color.White,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                textAlign = TextAlign.Center,
                                modifier = Modifier
                                    .weight(1f)
                                    .padding(horizontal = 8.dp)
                            )

                            // Left side in RTL: New Chat icon button
                            IconButton(
                                onClick = onNewChat,
                                modifier = Modifier.testTag("new_chat_button")
                            ) {
                                Icon(
                                    imageVector = Icons.Default.AddComment,
                                    contentDescription = "گفتگوی جدید",
                                    tint = CyberCyan,
                                    modifier = Modifier.size(22.dp)
                                )
                            }
                        }
                    }
                },
                bottomBar = {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .windowInsetsPadding(
                                WindowInsets.navigationBars.union(WindowInsets.ime)
                            )
                    ) {
                        // Attached Image Preview Banner
                        AnimatedVisibility(
                            visible = attachedImageUri != null,
                            enter = slideInVertically { it } + fadeIn(),
                            exit = fadeOut()
                        ) {
                            if (attachedImageUri != null) {
                                Box(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .background(CardNavy)
                                        .padding(horizontal = 16.dp, vertical = 8.dp)
                                ) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        modifier = Modifier.fillMaxWidth()
                                    ) {
                                        Row(verticalAlignment = Alignment.CenterVertically) {
                                            AsyncImage(
                                                model = attachedImageUri,
                                                contentDescription = "Attached Image Preview",
                                                modifier = Modifier
                                                    .size(52.dp)
                                                    .clip(RoundedCornerShape(8.dp))
                                                    .border(1.dp, CyberCyan, RoundedCornerShape(8.dp)),
                                                contentScale = ContentScale.Crop
                                            )
                                            Spacer(modifier = Modifier.width(12.dp))
                                            Text(
                                                text = if (isImageQuotaExhausted) "اعتبار تحلیل تصویر شما تمام شده است." else "تصویر آماده ارسال جهت تحلیل هوش مصنوعی",
                                                fontSize = 12.sp,
                                                color = if (isImageQuotaExhausted) ErrorRed else CyberCyan
                                            )
                                        }

                                        IconButton(
                                            onClick = onRemoveImage,
                                            modifier = Modifier.size(32.dp)
                                        ) {
                                            Icon(
                                                imageVector = Icons.Default.Close,
                                                contentDescription = "Remove attached image",
                                                tint = ErrorRed
                                            )
                                        }
                                    }
                                }
                            }
                        }

                        // Quota Warning if text exhausted and no image
                        if (isChatQuotaExhausted && attachedImageUri == null) {
                            Surface(
                                modifier = Modifier.fillMaxWidth(),
                                color = ErrorRed.copy(alpha = 0.12f)
                            ) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 14.dp, vertical = 5.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween
                                ) {
                                    Text(
                                        text = quotaExhaustedMessage,
                                        color = Color(0xFFFF9E9E),
                                        fontSize = 11.5.sp
                                    )
                                    Text(
                                        text = "ارتقا به اشتراک",
                                        color = Color(0xFFFACC15),
                                        fontSize = 11.5.sp,
                                        fontWeight = FontWeight.Bold,
                                        modifier = Modifier.clickable {
                                            cancelPendingQuotaTimer()
                                            onOpenSubscription()
                                        }
                                    )
                                }
                            }
                        }

                        // Bottom Input Bar
                        Surface(
                            modifier = Modifier.fillMaxWidth(),
                            color = CardNavy,
                            tonalElevation = 6.dp
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 10.dp, vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                // Attach Image Button (Gallery / Vision)
                                IconButton(
                                    onClick = {
                                        if (isImageAnalysisQuotaExhausted) {
                                            handleQuotaExhaustion()
                                        } else if (!isSending) {
                                            photoPickerLauncher.launch(
                                                PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                                            )
                                        }
                                    },
                                    enabled = !isSending,
                                    modifier = Modifier
                                        .size(40.dp)
                                        .testTag("attach_image_button")
                                ) {
                                    Icon(
                                        imageVector = Icons.Default.Image,
                                        contentDescription = if (isImageAnalysisQuotaExhausted) quotaExhaustedMessage else "Attach Image",
                                        tint = when {
                                            isImageAnalysisQuotaExhausted -> Color(0xFF64748B)
                                            attachedImageUri != null -> CyberCyan
                                            else -> Color.Gray
                                        },
                                        modifier = Modifier.size(24.dp)
                                    )
                                }

                                // Generate AI Image Button
                                IconButton(
                                    onClick = {
                                        if (isSending) return@IconButton
                                        if (isImageGenerationQuotaExhausted) {
                                            handleQuotaExhaustion()
                                            return@IconButton
                                        }
                                        if (inputText.isBlank()) {
                                            Toast.makeText(context, "لطفاً توضیحات تصویر مورد نظر خود را بنویسید (مثال: یک گربه فضانورد)", Toast.LENGTH_SHORT).show()
                                        } else {
                                            onGenerateImage()
                                        }
                                    },
                                    enabled = !isSending,
                                    modifier = Modifier
                                        .size(40.dp)
                                        .testTag("generate_image_button")
                                ) {
                                    Icon(
                                        imageVector = Icons.Default.AutoAwesome,
                                        contentDescription = if (isImageGenerationQuotaExhausted) quotaExhaustedMessage else "تولید تصویر با هوش مصنوعی",
                                        tint = when {
                                            isImageGenerationQuotaExhausted -> Color(0xFF64748B)
                                            inputText.isNotBlank() -> Color(0xFFFACC15)
                                            else -> CyberCyan.copy(alpha = 0.85f)
                                        },
                                        modifier = Modifier.size(23.dp)
                                    )
                                }

                                Spacer(modifier = Modifier.width(4.dp))

                                // Text Input
                                val placeholderText = when {
                                    attachedImageUri != null && isImageAnalysisQuotaExhausted -> quotaExhaustedMessage
                                    attachedImageUri != null -> "سوال درباره این تصویر..."
                                    isChatQuotaExhausted -> quotaExhaustedMessage
                                    else -> "از BIGI GPT بپرسید..."
                                }
                                val isInputEnabled = !isSending

                                OutlinedTextField(
                                    value = inputText,
                                    onValueChange = onInputTextChange,
                                    enabled = isInputEnabled,
                                    placeholder = {
                                        Text(
                                            text = placeholderText,
                                            fontSize = 13.5.sp,
                                            color = if (isChatQuotaExhausted && attachedImageUri == null) ErrorRed.copy(alpha = 0.8f) else Color(0xFF64748B)
                                        )
                                    },
                                    maxLines = 4,
                                    shape = RoundedCornerShape(20.dp),
                                    colors = OutlinedTextFieldDefaults.colors(
                                        focusedBorderColor = CyberCyan,
                                        unfocusedBorderColor = Color(0xFF334155),
                                        disabledBorderColor = Color(0xFF263238),
                                        focusedTextColor = Color.White,
                                        unfocusedTextColor = Color.White,
                                        disabledTextColor = Color.Gray,
                                        focusedContainerColor = DeepSpaceNavy,
                                        unfocusedContainerColor = DeepSpaceNavy,
                                        disabledContainerColor = Color(0xFF0F172A)
                                    ),
                                    modifier = Modifier
                                        .weight(1f)
                                        .testTag("chat_text_input")
                                )

                                Spacer(modifier = Modifier.width(6.dp))

                                // Send Button
                                val isQuotaExhaustedForSend = when {
                                    attachedImageUri != null -> isImageAnalysisQuotaExhausted
                                    else -> isChatQuotaExhausted
                                }
                                val hasContentToSend = attachedImageUri != null || inputText.isNotBlank()

                                IconButton(
                                    onClick = {
                                        if (isSending) return@IconButton
                                        if (isQuotaExhaustedForSend) {
                                            handleQuotaExhaustion()
                                            return@IconButton
                                        }
                                        if (hasContentToSend) {
                                            onSendMessage()
                                        }
                                    },
                                    enabled = !isSending,
                                    modifier = Modifier
                                        .size(44.dp)
                                        .clip(CircleShape)
                                        .background(
                                            when {
                                                isSending -> Color(0xFF1E293B)
                                                isQuotaExhaustedForSend -> Color(0xFF334155).copy(alpha = 0.5f)
                                                hasContentToSend -> CyberCyan
                                                else -> Color(0xFF1E293B)
                                            }
                                        )
                                        .testTag("chat_send_button")
                                ) {
                                    Icon(
                                        imageVector = Icons.AutoMirrored.Filled.Send,
                                        contentDescription = if (isQuotaExhaustedForSend) quotaExhaustedMessage else "Send",
                                        tint = when {
                                            isSending -> Color(0xFF64748B)
                                            isQuotaExhaustedForSend -> Color(0xFF94A3B8)
                                            hasContentToSend -> Color(0xFF041E28)
                                            else -> Color(0xFF64748B)
                                        },
                                        modifier = Modifier.size(20.dp)
                                    )
                                }
                            }
                        }
                    }
                }
            ) { innerPadding ->
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(innerPadding)
                        .consumeWindowInsets(innerPadding)
                ) {
                    // Error Banner if any
                    AnimatedVisibility(visible = !errorMessage.isNullOrBlank()) {
                        Card(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 12.dp, vertical = 6.dp)
                                .testTag("chat_error_banner"),
                            shape = RoundedCornerShape(10.dp),
                            colors = CardDefaults.cardColors(containerColor = ErrorRed.copy(alpha = 0.18f)),
                            border = CardDefaults.outlinedCardBorder().copy(
                                brush = Brush.horizontalGradient(listOf(ErrorRed.copy(alpha = 0.6f), ErrorRed.copy(alpha = 0.3f)))
                            )
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 12.dp, vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Row(
                                    modifier = Modifier.weight(1f),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Text(
                                        text = "⚠️",
                                        fontSize = 14.sp
                                    )
                                    Spacer(modifier = Modifier.width(8.dp))
                                    Text(
                                        text = errorMessage ?: "",
                                        color = Color(0xFFFF8080),
                                        fontSize = 12.5.sp,
                                        lineHeight = 18.sp
                                    )
                                    if (errorMessage?.contains("سهمیه") == true || errorMessage?.contains("محدودیت") == true || errorMessage?.contains("اعتبار") == true) {
                                        Spacer(modifier = Modifier.width(6.dp))
                                        Surface(
                                            shape = RoundedCornerShape(6.dp),
                                            color = Color(0xFFFACC15),
                                            modifier = Modifier.clickable {
                                                cancelPendingQuotaTimer()
                                                onOpenSubscription()
                                            }
                                        ) {
                                            Text(
                                                text = "ارتقا به اشتراک",
                                                color = DeepSpaceNavy,
                                                fontSize = 11.sp,
                                                fontWeight = FontWeight.Bold,
                                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                                            )
                                        }
                                    } else {
                                        Spacer(modifier = Modifier.width(6.dp))
                                        Surface(
                                            shape = RoundedCornerShape(6.dp),
                                            color = CyberCyan.copy(alpha = 0.2f),
                                            border = BorderStroke(1.dp, CyberCyan.copy(alpha = 0.6f)),
                                            modifier = Modifier.clickable {
                                                onDismissError()
                                                onSendMessage()
                                            }
                                        ) {
                                            Text(
                                                text = "تلاش مجدد",
                                                color = CyberCyan,
                                                fontSize = 11.sp,
                                                fontWeight = FontWeight.Bold,
                                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp)
                                            )
                                        }
                                    }
                                }
                                IconButton(
                                    onClick = onDismissError,
                                    modifier = Modifier.size(28.dp)
                                ) {
                                    Icon(
                                        imageVector = Icons.Default.Close,
                                        contentDescription = "Dismiss error",
                                        tint = Color.LightGray,
                                        modifier = Modifier.size(16.dp)
                                    )
                                }
                            }
                        }
                    }

                    // Messages LazyColumn or Empty State
                    if (messages.isEmpty()) {
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp),
                            contentAlignment = Alignment.Center
                        ) {
                            ChatEmptyState(
                                userName = userName,
                                onSelectPrompt = onPromptSelected
                            )
                        }
                    } else {
                        LazyColumn(
                            state = listState,
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp),
                            contentPadding = PaddingValues(vertical = 12.dp),
                            verticalArrangement = Arrangement.spacedBy(14.dp)
                        ) {
                            items(messages, key = { it.id }) { msg ->
                                ChatMessageItem(
                                    message = msg,
                                    onCopy = {
                                        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                        val clip = ClipData.newPlainText("BIGI GPT Message", msg.text)
                                        clipboard.setPrimaryClip(clip)
                                        Toast.makeText(context, "پیام کپی شد", Toast.LENGTH_SHORT).show()
                                    },
                                    onEditImage = { editPrompt ->
                                        onInputTextChange(editPrompt)
                                        onGenerateImage()
                                    }
                                )
                            }

                            // Typing Indicator when waiting for Groq
                            if (isSending) {
                                item {
                                    val lastMessageHasImage = messages.lastOrNull()?.let {
                                        it.localImageUri != null || it.localImagePath != null
                                    } == true
                                    AiTypingIndicator(
                                        isAnalyzingImage = lastMessageHasImage,
                                        isGeneratingImage = isGeneratingImage
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * Single Row Item in Navigation Drawer for Conversation History
 */
@Composable
private fun DrawerConversationRow(
    conversation: ConversationItem,
    isSelected: Boolean,
    onClick: () -> Unit,
    onDelete: () -> Unit
) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(10.dp),
        color = if (isSelected) Color(0xFF14243B) else Color(0xFF0D1627),
        border = if (isSelected) BorderStroke(1.2.dp, CyberCyan) else BorderStroke(0.8.dp, Color(0xFF1B283D)),
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 2.dp)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 10.dp, vertical = 9.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Row(
                modifier = Modifier.weight(1f),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(
                    imageVector = Icons.Default.Forum,
                    contentDescription = null,
                    tint = if (isSelected) CyberCyan else TextSecondaryDark,
                    modifier = Modifier.size(16.dp)
                )
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = conversation.effectiveTitle,
                    fontSize = 13.sp,
                    fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Normal,
                    color = if (isSelected) CyberCyan else Color.White,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }

            IconButton(
                onClick = onDelete,
                modifier = Modifier
                    .size(28.dp)
                    .testTag("delete_conversation_${conversation.effectiveId}")
            ) {
                Icon(
                    imageVector = Icons.Default.Delete,
                    contentDescription = "حذف گفتگو",
                    tint = ErrorRed.copy(alpha = 0.65f),
                    modifier = Modifier.size(15.dp)
                )
            }
        }
    }
}

/**
 * Groups conversations into "امروز", "دیروز", and "قدیمی‌تر"
 */
private fun groupConversationsByDate(conversations: List<ConversationItem>): Map<String, List<ConversationItem>> {
    val groups = linkedMapOf<String, MutableList<ConversationItem>>(
        "امروز" to mutableListOf(),
        "دیروز" to mutableListOf(),
        "قدیمی‌تر" to mutableListOf()
    )

    val now = Calendar.getInstance()
    val todayYear = now.get(Calendar.YEAR)
    val todayDay = now.get(Calendar.DAY_OF_YEAR)

    val parsers = listOf(
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") },
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") },
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSXXX", Locale.US),
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssXXX", Locale.US),
        SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US),
        SimpleDateFormat("yyyy-MM-dd", Locale.US)
    )

    for (conv in conversations) {
        val dateStr = conv.updatedAt ?: conv.createdAt
        var parsed: Date? = null
        if (!dateStr.isNullOrBlank()) {
            for (p in parsers) {
                try {
                    parsed = p.parse(dateStr)
                    if (parsed != null) break
                } catch (_: Exception) {}
            }
        }

        if (parsed == null) {
            groups["قدیمی‌تر"]?.add(conv)
            continue
        }

        val itemCal = Calendar.getInstance().apply { time = parsed }
        val diffDays = if (itemCal.get(Calendar.YEAR) == todayYear) {
            todayDay - itemCal.get(Calendar.DAY_OF_YEAR)
        } else if (itemCal.get(Calendar.YEAR) == todayYear - 1) {
            (todayDay + 365) - itemCal.get(Calendar.DAY_OF_YEAR)
        } else {
            999
        }

        when {
            diffDays == 0 -> groups["امروز"]?.add(conv)
            diffDays == 1 -> groups["دیروز"]?.add(conv)
            else -> groups["قدیمی‌تر"]?.add(conv)
        }
    }

    return groups.filterValues { it.isNotEmpty() }
}

/**
 * Empty state shown before messages are sent
 */
@Composable
fun ChatEmptyState(
    userName: String,
    onSelectPrompt: (String) -> Unit
) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
        modifier = Modifier.fillMaxWidth()
    ) {
        Box(
            modifier = Modifier
                .size(72.dp)
                .clip(CircleShape)
                .border(2.dp, CyberCyan, CircleShape)
                .background(Color(0xFF0F1A2E)),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                imageVector = Icons.Default.SmartToy,
                contentDescription = "BIGI GPT",
                tint = CyberCyan,
                modifier = Modifier.size(40.dp)
            )
        }

        Spacer(modifier = Modifier.height(14.dp))

        Text(
            text = "BIGI GPT",
            fontSize = 22.sp,
            fontWeight = FontWeight.Bold,
            color = Color.White
        )

        Spacer(modifier = Modifier.height(6.dp))

        Text(
            text = "سلام ${if (userName.isNotBlank()) userName else ""} 👋",
            fontSize = 17.sp,
            fontWeight = FontWeight.Medium,
            color = CyberCyan
        )

        Text(
            text = "چطور می‌توانم کمکتان کنم؟",
            fontSize = 14.sp,
            color = TextSecondaryDark
        )

        Spacer(modifier = Modifier.height(24.dp))

        // Suggestion Chips
        val suggestions = listOf(
            "یک گربه فضانورد بساز",
            "یک متن برای من بنویس",
            "این موضوع را توضیح بده",
            "در برنامه‌نویسی کمکم کن"
        )

        Column(
            verticalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth()
        ) {
            suggestions.forEach { prompt ->
                Card(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { onSelectPrompt(prompt) },
                    shape = RoundedCornerShape(12.dp),
                    colors = CardDefaults.cardColors(containerColor = CardNavy),
                    border = CardDefaults.outlinedCardBorder().copy(
                        brush = Brush.horizontalGradient(
                            listOf(CyberCyan.copy(alpha = 0.3f), NeonIndigo.copy(alpha = 0.2f))
                        )
                    )
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = "💡",
                            fontSize = 16.sp
                        )
                        Spacer(modifier = Modifier.width(10.dp))
                        Text(
                            text = prompt,
                            fontSize = 13.5.sp,
                            color = TextPrimaryDark,
                            fontWeight = FontWeight.Medium
                        )
                    }
                }
            }
        }
    }
}

@Composable
fun ChatMessageItem(
    message: UiChatMessage,
    onCopy: () -> Unit,
    onEditImage: (String) -> Unit = {}
) {
    val isUser = message.sender == MessageSender.USER
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var showEditDialog by remember { mutableStateOf(false) }
    var editPromptInput by remember { mutableStateOf("") }
    var isSavingImage by remember { mutableStateOf(false) }
    var imageLoadFailed by remember(message.id, message.imageUrl, message.localImagePath) { mutableStateOf(false) }

    val localImageFile = remember(message.localImagePath, message.imageUrl) {
        LocalImageStorage.resolveLocalFile(context, message.localImagePath ?: message.imageUrl)
    }

    val generatedBitmap = remember(localImageFile, message.generatedImageBase64, message.imageUrl) {
        if (localImageFile != null) {
            null
        } else {
            val b64 = message.generatedImageBase64
                ?: if (message.imageUrl?.startsWith("data:", ignoreCase = true) == true) message.imageUrl else null
            if (b64 != null) decodeBase64ToBitmap(b64) else null
        }
    }
    val hasImage = localImageFile != null ||
        message.localImageUri != null ||
        generatedBitmap != null ||
        (!message.imageUrl.isNullOrBlank() && !imageLoadFailed)

    if (showEditDialog) {
        AlertDialog(
            onDismissRequest = { showEditDialog = false },
            title = {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        imageVector = Icons.Default.Edit,
                        contentDescription = "ویرایش تصویر",
                        tint = CyberCyan,
                        modifier = Modifier.size(20.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = "ویرایش هوشمند تصویر",
                        color = Color.White,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Bold
                    )
                }
            },
            text = {
                Column {
                    Text(
                        text = "درخواست تغییرات مورد نظر خود را بنویسید (مثلاً تغییر پس‌زمینه، تغییر رنگ‌ها، سبک یا نورپردازی). نسخه اصلی تصویر محفوظ خواهد ماند.",
                        color = TextSecondaryDark,
                        fontSize = 12.5.sp,
                        lineHeight = 18.sp
                    )
                    Spacer(modifier = Modifier.height(10.dp))

                    // Quick suggestion chips
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        listOf("تغییر پس‌زمینه", "تغییر رنگ‌ها", "نورپردازی سینمایی", "سبک نئونی", "افزودن شیء").forEach { chip ->
                            Surface(
                                shape = RoundedCornerShape(8.dp),
                                color = CyberCyan.copy(alpha = 0.12f),
                                border = BorderStroke(0.8.dp, CyberCyan.copy(alpha = 0.35f)),
                                modifier = Modifier.clickable {
                                    editPromptInput = if (editPromptInput.isBlank()) chip else "$editPromptInput، $chip"
                                }
                            ) {
                                Text(
                                    text = chip,
                                    color = CyberCyan,
                                    fontSize = 11.5.sp,
                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
                                )
                            }
                        }
                    }

                    Spacer(modifier = Modifier.height(10.dp))

                    OutlinedTextField(
                        value = editPromptInput,
                        onValueChange = { editPromptInput = it },
                        placeholder = {
                            Text(
                                text = "تغییرات مورد نظر را اینجا بنویسید...",
                                color = Color.Gray,
                                fontSize = 12.5.sp
                            )
                        },
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 90.dp),
                        shape = RoundedCornerShape(10.dp),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = CyberCyan,
                            unfocusedBorderColor = Color(0xFF334155),
                            focusedTextColor = Color.White,
                            unfocusedTextColor = Color.White,
                            focusedContainerColor = DeepSpaceNavy,
                            unfocusedContainerColor = DeepSpaceNavy
                        )
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val prompt = editPromptInput.trim()
                        if (prompt.isNotBlank()) {
                            showEditDialog = false
                            onEditImage(prompt)
                            editPromptInput = ""
                        } else {
                            Toast.makeText(context, "لطفاً توضیحات تغییرات را وارد کنید.", Toast.LENGTH_SHORT).show()
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = CyberCyan, contentColor = Color(0xFF030712)),
                    shape = RoundedCornerShape(8.dp)
                ) {
                    Text("اعمال ویرایش", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                }
            },
            dismissButton = {
                TextButton(onClick = { showEditDialog = false }) {
                    Text("انصراف", color = Color.Gray, fontSize = 13.sp)
                }
            },
            containerColor = CardNavy,
            shape = RoundedCornerShape(16.dp)
        )
    }

    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = if (isUser) Arrangement.End else Arrangement.Start
    ) {
        if (!isUser) {
            // AI Avatar
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .clip(CircleShape)
                    .border(1.dp, CyberCyan, CircleShape)
                    .background(Color(0xFF0F1A2E)),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.Default.SmartToy,
                    contentDescription = "BIGI GPT",
                    tint = CyberCyan,
                    modifier = Modifier.size(18.dp)
                )
            }
            Spacer(modifier = Modifier.width(8.dp))
        }

        // Message Bubble
        Card(
            shape = RoundedCornerShape(
                topStart = 16.dp,
                topEnd = 16.dp,
                bottomStart = if (isUser) 16.dp else 4.dp,
                bottomEnd = if (isUser) 4.dp else 16.dp
            ),
            colors = CardDefaults.cardColors(
                containerColor = if (isUser) UserBubbleDark else AiBubbleDark
            ),
            border = CardDefaults.outlinedCardBorder().copy(
                brush = Brush.horizontalGradient(
                    if (isUser) listOf(Color(0xFF334155), Color(0xFF1E293B))
                    else listOf(Color(0xFF0284C7).copy(alpha = 0.4f), Color(0xFF6366F1).copy(alpha = 0.2f))
                )
            ),
            modifier = Modifier.widthIn(max = 320.dp)
        ) {
            Column(modifier = Modifier.padding(12.dp)) {
                // Image Display: prefer private internal file -> temporary Uri -> legacy Base64 Bitmap -> legacy URL
                if (localImageFile != null) {
                    if (isUser) {
                        AsyncImage(
                            model = localImageFile,
                            contentDescription = "User attached image",
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(180.dp)
                                .clip(RoundedCornerShape(10.dp)),
                            contentScale = ContentScale.Crop
                        )
                    } else {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .border(1.2.dp, CyberCyan.copy(alpha = 0.6f), RoundedCornerShape(12.dp))
                        ) {
                            AsyncImage(
                                model = localImageFile,
                                contentDescription = "Generated Image",
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 180.dp, max = 320.dp),
                                contentScale = ContentScale.Fit
                            )
                        }
                    }
                    Spacer(modifier = Modifier.height(8.dp))
                } else if (message.localImageUri != null) {
                    AsyncImage(
                        model = message.localImageUri,
                        contentDescription = "User attached image",
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(180.dp)
                            .clip(RoundedCornerShape(10.dp)),
                        contentScale = ContentScale.Crop
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                } else if (generatedBitmap != null) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .border(1.2.dp, CyberCyan.copy(alpha = 0.6f), RoundedCornerShape(12.dp))
                    ) {
                        AsyncImage(
                            model = generatedBitmap,
                            contentDescription = "Generated Image",
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 180.dp, max = 320.dp),
                            contentScale = ContentScale.Fit
                        )
                    }
                    Spacer(modifier = Modifier.height(8.dp))
                } else if (!message.imageUrl.isNullOrBlank() && !message.imageUrl.startsWith("data:", ignoreCase = true)) {
                    if (!imageLoadFailed) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .border(1.2.dp, CyberCyan.copy(alpha = 0.6f), RoundedCornerShape(12.dp))
                        ) {
                            AsyncImage(
                                model = message.imageUrl,
                                contentDescription = "Chat Image",
                                onError = { imageLoadFailed = true },
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 180.dp, max = 320.dp),
                                contentScale = ContentScale.Fit
                            )
                        }
                    } else {
                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = Color(0xFF0F172A),
                            border = BorderStroke(1.dp, Color(0xFF334155)),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Text(
                                text = "تصویر قدیمی در حافظه دستگاه یافت نشد.",
                                color = TextSecondaryDark,
                                fontSize = 11.5.sp,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp)
                            )
                        }
                    }
                    Spacer(modifier = Modifier.height(8.dp))
                }

                // Image Actions Row (Download and Edit) - available on any reachable image
                if (hasImage && !imageLoadFailed) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(bottom = 8.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        // Download Image Button
                        Surface(
                            shape = RoundedCornerShape(8.dp),
                            color = Color(0xFF0F2038),
                            border = BorderStroke(1.dp, CyberCyan.copy(alpha = 0.4f)),
                            modifier = Modifier
                                .weight(1f)
                                .clickable(enabled = !isSavingImage) {
                                    isSavingImage = true
                                    scope.launch {
                                        try {
                                            val saved = withContext(Dispatchers.IO) {
                                                ImageSaver.saveImage(
                                                    context = context,
                                                    bitmap = generatedBitmap,
                                                    base64Data = message.generatedImageBase64 ?: message.imageUrl,
                                                    localFile = localImageFile,
                                                    imageUri = message.localImageUri
                                                )
                                            }
                                            Toast.makeText(
                                                context,
                                                if (saved) "تصویر در گالری ذخیره شد" else "خطا در ذخیره تصویر در گالری",
                                                Toast.LENGTH_SHORT
                                            ).show()
                                        } finally {
                                            isSavingImage = false
                                        }
                                    }
                                }
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
                                horizontalArrangement = Arrangement.Center,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                if (isSavingImage) {
                                    CircularProgressIndicator(
                                        color = CyberCyan,
                                        modifier = Modifier.size(14.dp),
                                        strokeWidth = 2.dp
                                    )
                                } else {
                                    Icon(
                                        imageVector = Icons.Default.Download,
                                        contentDescription = "دانلود تصویر",
                                        tint = CyberCyan,
                                        modifier = Modifier.size(15.dp)
                                    )
                                }
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(
                                    text = "دانلود",
                                    fontSize = 12.sp,
                                    color = CyberCyan,
                                    fontWeight = FontWeight.Medium
                                )
                            }
                        }

                        // Edit Image Button
                        Surface(
                            shape = RoundedCornerShape(8.dp),
                            color = Color(0xFF1E1B4B).copy(alpha = 0.7f),
                            border = BorderStroke(1.dp, Color(0xFF818CF8).copy(alpha = 0.4f)),
                            modifier = Modifier
                                .weight(1f)
                                .clickable {
                                    showEditDialog = true
                                }
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
                                horizontalArrangement = Arrangement.Center,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Icon(
                                    imageVector = Icons.Default.Edit,
                                    contentDescription = "ویرایش تصویر",
                                    tint = Color(0xFFA5B4FC),
                                    modifier = Modifier.size(14.dp)
                                )
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(
                                    text = "ویرایش",
                                    fontSize = 12.sp,
                                    color = Color(0xFFA5B4FC),
                                    fontWeight = FontWeight.Medium
                                )
                            }
                        }
                    }
                }

                // Render Message with Markdown and Code Block support (only if non-blank, or if message has no image)
                val cleanText = message.text.trim()
                val shouldShowText = cleanText.isNotBlank() && (!hasImage || isUser)

                if (shouldShowText) {
                    FormattedMessageContent(
                        text = cleanText,
                        isUser = isUser
                    )
                    Spacer(modifier = Modifier.height(6.dp))
                }

                // Footer row with copy button or retry indicator
                if (isUser && message.isError) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.End,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = "ارسال ناموفق",
                            color = ErrorRed,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Medium
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Icon(
                            imageVector = Icons.Default.Refresh,
                            contentDescription = "Retry sending",
                            tint = ErrorRed,
                            modifier = Modifier.size(14.dp)
                        )
                    }
                } else if (!isUser && shouldShowText) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.End,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        IconButton(
                            onClick = onCopy,
                            modifier = Modifier.size(24.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Default.ContentCopy,
                                contentDescription = "Copy message",
                                tint = Color.Gray,
                                modifier = Modifier.size(14.dp)
                            )
                        }
                    }
                }
            }
        }
    }
}

/**
 * Parses and formats message content (handling ```code blocks```, **bold**, and inline code)
 */
@Composable
fun FormattedMessageContent(
    text: String,
    isUser: Boolean
) {
    val context = LocalContext.current

    if (text.contains("```")) {
        val parts = text.split("```")
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            parts.forEachIndexed { index, part ->
                if (index % 2 == 1) {
                    // Code block
                    val lines = part.trim().lines()
                    val firstLine = lines.firstOrNull() ?: ""
                    val codeContent = if (lines.size > 1 && firstLine.length < 20 && !firstLine.contains(" ")) {
                        lines.drop(1).joinToString("\n")
                    } else {
                        part.trim()
                    }
                    val languageTag = if (lines.size > 1 && firstLine.length < 20 && !firstLine.contains(" ")) firstLine else "code"

                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(8.dp))
                            .background(Color(0xFF0F172A))
                            .border(1.dp, Color(0xFF334155), RoundedCornerShape(8.dp))
                            .padding(8.dp)
                    ) {
                        Column {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = languageTag,
                                    fontSize = 10.sp,
                                    color = CyberCyan,
                                    fontFamily = FontFamily.Monospace
                                )
                                Text(
                                    text = "کپی کد",
                                    fontSize = 11.sp,
                                    color = Color.LightGray,
                                    modifier = Modifier
                                        .clickable {
                                            val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                            val clip = ClipData.newPlainText("Code", codeContent)
                                            clipboard.setPrimaryClip(clip)
                                            Toast.makeText(context, "کد کپی شد", Toast.LENGTH_SHORT).show()
                                        }
                                        .padding(4.dp)
                                )
                            }
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                text = codeContent,
                                fontSize = 12.5.sp,
                                fontFamily = FontFamily.Monospace,
                                color = Color(0xFF38BDF8),
                                modifier = Modifier.horizontalScroll(rememberScrollState())
                            )
                        }
                    }
                } else if (part.isNotBlank()) {
                    MarkdownTextSegment(part.trim(), isUser)
                }
            }
        }
    } else {
        MarkdownTextSegment(text, isUser)
    }
}

@Composable
fun MarkdownTextSegment(
    text: String,
    isUser: Boolean
) {
    val annotated = buildAnnotatedString {
        var cursor = 0
        val regex = Regex("(\\*\\*|__)(.*?)\\1|`([^`]+)`")
        val matches = regex.findAll(text)

        matches.forEach { match ->
            if (match.range.first > cursor) {
                append(text.substring(cursor, match.range.first))
            }

            if (match.value.startsWith("`")) {
                val code = match.groupValues[3]
                withStyle(
                    SpanStyle(
                        fontFamily = FontFamily.Monospace,
                        color = CyberCyan,
                        background = Color(0x3300E5FF)
                    )
                ) {
                    append(" $code ")
                }
            } else {
                val boldText = match.groupValues[2]
                withStyle(SpanStyle(fontWeight = FontWeight.Bold, color = if (isUser) Color.White else TextPrimaryDark)) {
                    append(boldText)
                }
            }
            cursor = match.range.last + 1
        }

        if (cursor < text.length) {
            append(text.substring(cursor))
        }
    }

    Text(
        text = annotated,
        fontSize = 14.5.sp,
        lineHeight = 22.sp,
        color = if (isUser) Color.White else TextPrimaryDark
    )
}

@Composable
fun AiTypingIndicator(
    isAnalyzingImage: Boolean = false,
    isGeneratingImage: Boolean = false
) {
    val transition = rememberInfiniteTransition(label = "dots")
    val alpha1 by transition.animateFloat(
        initialValue = 0.3f, targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(600), repeatMode = RepeatMode.Reverse),
        label = "dot1"
    )
    val alpha2 by transition.animateFloat(
        initialValue = 0.3f, targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(600, delayMillis = 200), repeatMode = RepeatMode.Reverse),
        label = "dot2"
    )
    val alpha3 by transition.animateFloat(
        initialValue = 0.3f, targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(600, delayMillis = 400), repeatMode = RepeatMode.Reverse),
        label = "dot3"
    )

    val statusText = when {
        isGeneratingImage -> "BIGI GPT در حال تولید تصویر..."
        isAnalyzingImage -> "BIGI GPT در حال تحلیل تصویر..."
        else -> "BIGI GPT در حال تفکر..."
    }

    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.padding(start = 40.dp, top = 4.dp, bottom = 4.dp)
    ) {
        Card(
            shape = RoundedCornerShape(12.dp),
            colors = CardDefaults.cardColors(containerColor = AiBubbleDark),
            border = CardDefaults.outlinedCardBorder().copy(
                brush = Brush.horizontalGradient(
                    listOf(CyberCyan.copy(alpha = 0.4f), NeonIndigo.copy(alpha = 0.2f))
                )
            )
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(statusText, fontSize = 12.sp, color = CyberCyan)
                Box(modifier = Modifier.size(6.dp).clip(CircleShape).background(CyberCyan.copy(alpha = alpha1)))
                Box(modifier = Modifier.size(6.dp).clip(CircleShape).background(CyberCyan.copy(alpha = alpha2)))
                Box(modifier = Modifier.size(6.dp).clip(CircleShape).background(CyberCyan.copy(alpha = alpha3)))
            }
        }
    }
}

fun decodeBase64ToBitmap(base64Str: String): Bitmap? {
    return try {
        val clean = if (base64Str.contains(",")) base64Str.substringAfter(",") else base64Str
        val decodedBytes = Base64.decode(clean.trim(), Base64.DEFAULT)
        BitmapFactory.decodeByteArray(decodedBytes, 0, decodedBytes.size)
    } catch (_: Exception) {
        null
    }
}

