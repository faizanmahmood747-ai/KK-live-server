package com.example.chingolive

import android.net.Uri
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Base64
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Backpack
import androidx.compose.material.icons.filled.Badge
import androidx.compose.material.icons.filled.Casino
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.Paid
import androidx.compose.material.icons.filled.SportsEsports
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.Store
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.ListenerRegistration
import com.google.firebase.firestore.SetOptions
import com.google.firebase.auth.FirebaseUser
import coil.compose.AsyncImage
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject
import java.io.IOException
import java.text.NumberFormat
import java.util.UUID
import java.util.Locale
import java.util.concurrent.TimeUnit

private val ProfileBackground = Color(0xFF080706)
private val ProfilePanel = Color(0xFF17120B)
private val ProfileGold = Color(0xFFFFC44D)
private val ProfileMuted = Color(0xFFBDB6AC)

private const val PROFILE_UPLOAD_URL =
    "https://kk-live-server.vercel.app/upload/profile-photo"
private val profileUploadClient = OkHttpClient.Builder()
    .connectTimeout(30, TimeUnit.SECONDS)
    .readTimeout(60, TimeUnit.SECONDS)
    .writeTimeout(60, TimeUnit.SECONDS)
    .build()
private val profileMainHandler = Handler(Looper.getMainLooper())

private data class ProfileUserData(
    val name: String = "User",
    val coins: Long = 0L,
    val vipLevel: Int = 0,
    val uid: String = "",
    val country: String = "",
    val photoUrl: String = ""
)

private fun uploadProfilePhotoWithImageKit(
    context: Context,
    user: FirebaseUser,
    uri: Uri,
    onResult: (Boolean, String) -> Unit
) {
    try {
        val input = context.contentResolver.openInputStream(uri)
        if (input == null) {
            onResult(false, "Cannot read the selected photo.")
            return
        }

        val imageBytes = input.use { it.readBytes() }
        if (imageBytes.isEmpty() || imageBytes.size > 3 * 1024 * 1024) {
            onResult(false, "Choose a photo smaller than 3 MB.")
            return
        }

        val mimeType = context.contentResolver.getType(uri) ?: "image/jpeg"
        if (mimeType !in listOf("image/jpeg", "image/png", "image/webp")) {
            onResult(false, "Choose a JPG, PNG, or WEBP photo.")
            return
        }

        user.getIdToken(true)
            .addOnSuccessListener { tokenResult ->
                val token = tokenResult.token
                if (token.isNullOrBlank()) {
                    onResult(false, "Login token is missing. Please sign in again.")
                    return@addOnSuccessListener
                }

                val bodyJson = JSONObject().apply {
                    put("file", Base64.encodeToString(imageBytes, Base64.NO_WRAP))
                    put("fileName", "profile_${user.uid}_${UUID.randomUUID()}")
                    put("mimeType", mimeType)
                }
                val body = bodyJson.toString().toRequestBody(
                    "application/json; charset=utf-8".toMediaType()
                )
                val request = Request.Builder()
                    .url(PROFILE_UPLOAD_URL)
                    .addHeader("Authorization", "Bearer $token")
                    .post(body)
                    .build()

                profileUploadClient.newCall(request).enqueue(object : Callback {
                    override fun onFailure(call: Call, error: IOException) {
                        profileMainHandler.post {
                            onResult(false, "ImageKit upload failed: ${error.message}")
                        }
                    }

                    override fun onResponse(call: Call, response: Response) {
                        response.use {
                            val responseText = it.body?.string().orEmpty()
                            val httpSuccess = it.isSuccessful
                            profileMainHandler.post {
                                try {
                                    val result = JSONObject(responseText)
                                    val imageUrl = result.optString("url")
                                    if (httpSuccess && imageUrl.startsWith("https://ik.imagekit.io/")) {
                                        onResult(true, imageUrl)
                                    } else {
                                        onResult(
                                            false,
                                            result.optString("message").ifBlank {
                                                "ImageKit did not return a photo URL."
                                            }
                                        )
                                    }
                                } catch (_: Exception) {
                                    onResult(false, "The upload server returned an unreadable response.")
                                }
                            }
                        }
                    }
                })
            }
            .addOnFailureListener { error ->
                onResult(false, error.localizedMessage ?: "Could not verify your login.")
            }
    } catch (error: Exception) {
        onResult(false, error.localizedMessage ?: "Could not read the selected photo.")
    }
}

@Composable
fun ProfileScreen(
    onLogout: () -> Unit = {},
    onNavigate: (String) -> Unit = {},
    onOpenVip: () -> Unit = { onNavigate("VIP Center") },
    onOpenHost: () -> Unit = { onNavigate("Host Center") }
) {
    var userData by remember {
        mutableStateOf(ProfileUserData())
    }
    var photoUploading by remember { mutableStateOf(false) }
    var photoMessage by remember { mutableStateOf("") }

    val context = LocalContext.current
    val currentUser = FirebaseAuth.getInstance().currentUser
    val uid = currentUser?.uid.orEmpty()

    val photoPicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.GetContent()
    ) { selectedPhoto: Uri? ->
        if (selectedPhoto != null && currentUser != null && uid.isNotBlank()) {
            photoUploading = true
            photoMessage = ""
            uploadProfilePhotoWithImageKit(context, currentUser, selectedPhoto) { success, result ->
                if (!success) {
                    photoUploading = false
                    photoMessage = result
                } else {
                    FirebaseFirestore.getInstance()
                        .collection("users")
                        .document(uid)
                        .set(mapOf("photoUrl" to result), SetOptions.merge())
                        .addOnSuccessListener {
                            userData = userData.copy(photoUrl = result)
                            photoUploading = false
                            photoMessage = "Profile photo updated"
                        }
                        .addOnFailureListener { error ->
                            photoUploading = false
                            photoMessage = error.localizedMessage ?: "Could not save photo URL"
                        }
                }
            }
        }
    }

    DisposableEffect(uid) {
        var registration: ListenerRegistration? = null

        if (uid.isNotBlank()) {
            registration = FirebaseFirestore.getInstance()
                .collection("users")
                .document(uid)
                .addSnapshotListener { snapshot, error ->
                    if (error == null && snapshot != null && snapshot.exists()) {
                        userData = ProfileUserData(
                            name = snapshot.getString("name")
                                ?: currentUser?.displayName
                                ?: "User",
                            coins = snapshot.getLong("coins") ?: 0L,
                            vipLevel = (snapshot.getLong("vipLevel") ?: 0L)
                                .toInt()
                                .coerceIn(0, 12),
                            uid = snapshot.getString("uid") ?: uid,
                            country = snapshot.getString("country") ?: "",
                            photoUrl = snapshot.getString("photoUrl")
                                ?: snapshot.getString("avatarUrl")
                                ?: currentUser?.photoUrl?.toString().orEmpty()
                        )
                    }
                }
        }

        onDispose {
            registration?.remove()
        }
    }

    Surface(
        modifier = Modifier.fillMaxSize(),
        color = ProfileBackground
    ) {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(
                start = 18.dp,
                top = 18.dp,
                end = 18.dp,
                bottom = 24.dp
            ),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            item {
                ProfileTopBar(onNavigate)
            }

            item {
                ProfileIdentity(
                    name = userData.name,
                    uid = userData.uid,
                    vipLevel = userData.vipLevel,
                    country = userData.country,
                    photoUrl = userData.photoUrl,
                    onEditPhoto = { photoPicker.launch("image/*") }
                )
            }

            if (photoUploading || photoMessage.isNotBlank()) {
                item {
                    Text(
                        text = if (photoUploading) "Uploading profile photo…" else photoMessage,
                        color = if (photoMessage.contains("Could not")) Color(0xFFFF8B9C) else ProfileGold,
                        fontSize = 12.sp,
                        modifier = Modifier.fillMaxWidth().padding(start = 4.dp)
                    )
                }
            }

            item {
                WalletPanels(
                    coins = userData.coins,
                    onNavigate = onNavigate
                )
            }

            item {
                SocialStats(onNavigate)
            }

            item {
                FeatureGrid(
                    onNavigate = onNavigate,
                    onOpenVip = onOpenVip,
                    onOpenHost = onOpenHost
                )
            }

            item {
                LogoutButton(onLogout)
            }
        }
    }
}

@Composable
private fun ProfileTopBar(onNavigate: (String) -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            "K.K LIVE",
            color = ProfileGold,
            fontSize = 18.sp,
            fontWeight = FontWeight.ExtraBold
        )

        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            SmallPill("⚙ Settings") {
                onNavigate("Settings")
            }

            SmallPill("⋯ More") {
                onNavigate("More")
            }
        }
    }
}

@Composable
private fun ProfileIdentity(
    name: String,
    uid: String,
    vipLevel: Int,
    country: String,
    photoUrl: String,
    onEditPhoto: () -> Unit
) {
    val frameColors = vipFrameColors(vipLevel)
    val transition = rememberInfiniteTransition(label = "profile frame")
    val frameGlow by transition.animateFloat(
        initialValue = 0.55f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(1500),
            repeatMode = RepeatMode.Reverse
        ),
        label = "gold frame glow"
    )

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(24.dp))
            .background(
                Brush.linearGradient(
                    listOf(
                        Color(0xFF4A3011),
                        Color(0xFF17120B)
                    )
                )
            )
            .padding(16.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            modifier = Modifier
                .size(88.dp)
                .clickable(onClick = onEditPhoto)
                .border(
                    width = 4.dp,
                    brush = Brush.linearGradient(frameColors.map { it.copy(alpha = frameGlow) }),
                    shape = CircleShape
                )
                .padding(5.dp)
                .border(
                    width = 2.dp,
                    color = Color.White.copy(alpha = 0.75f),
                    shape = CircleShape
                )
                .padding(3.dp)
                .clip(CircleShape)
                .background(Color(0xFF251532)),
            contentAlignment = Alignment.Center
        ) {
            if (photoUrl.isNotBlank()) {
                AsyncImage(
                    model = photoUrl,
                    contentDescription = "Profile photo",
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize().clip(CircleShape)
                )
            } else {
                Text(
                    text = name.trim().firstOrNull()?.uppercase() ?: "K",
                    color = ProfileGold,
                    fontSize = 34.sp,
                    fontWeight = FontWeight.ExtraBold
                )
            }

            if (vipLevel > 0) {
                Text(
                    text = "VIP $vipLevel",
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .clip(RoundedCornerShape(10.dp))
                        .background(
                            Brush.horizontalGradient(frameColors)
                        )
                        .padding(horizontal = 8.dp, vertical = 2.dp),
                    color = Color.White,
                    fontSize = 9.sp,
                    fontWeight = FontWeight.Black
                )
            }
        }

        Spacer(Modifier.width(14.dp))

        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(5.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = name,
                    color = Color.White,
                    fontSize = 19.sp,
                    fontWeight = FontWeight.Bold
                )

                Spacer(Modifier.width(6.dp))

                if (vipLevel > 0) {
                    Text(
                        text = "VIP $vipLevel",
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .background(
                                Brush.horizontalGradient(frameColors)
                            )
                            .padding(horizontal = 7.dp, vertical = 3.dp),
                        color = Color.White,
                        fontSize = 9.sp,
                        fontWeight = FontWeight.Bold
                    )
                }
            }

            Text(
                text = "ID: ${if (uid.isNotBlank()) uid.takeLast(8) else "Not available"}",
                color = ProfileMuted,
                fontSize = 11.sp
            )

            if (country.isNotBlank()) {
                Text(
                    text = "🌍 $country",
                    color = ProfileMuted,
                    fontSize = 11.sp
                )
            }

            Text(
                text = if (vipLevel > 0) {
                    "✨ VIP Member"
                } else {
                    "✨ Live your moment"
                },
                color = ProfileGold,
                fontSize = 11.sp
            )
        }

        Text(
            "✎",
            color = Color.White,
            fontSize = 20.sp,
            modifier = Modifier
                .clickable(onClick = onEditPhoto)
                .padding(4.dp)
        )
    }
}

private fun vipFrameColors(level: Int): List<Color> {
    return when (level) {
        1 -> listOf(Color(0xFFB7C5D3), Color(0xFF65758B))
        2 -> listOf(Color(0xFF56D6C9), Color(0xFF168C91))
        3 -> listOf(Color(0xFF62A9FF), Color(0xFF3156C9))
        4 -> listOf(Color(0xFFB58AFF), Color(0xFF7038C8))
        5 -> listOf(Color(0xFFFF8BCB), Color(0xFFD52D91))
        6 -> listOf(Color(0xFFFFA45E), Color(0xFFD65324))
        7 -> listOf(Color(0xFFFFE27A), Color(0xFFB77A19))
        8 -> listOf(Color(0xFFFFD36A), Color(0xFFFF7B35))
        9 -> listOf(Color(0xFF70F0FF), Color(0xFF2676D8))
        10 -> listOf(Color(0xFFFF7D91), Color(0xFF9B235E))
        11 -> listOf(Color(0xFFE2C0FF), Color(0xFF8747D6))
        12 -> listOf(Color(0xFFFFF2B0), Color(0xFFFF9E2C), Color(0xFFE94D8A))
        else -> listOf(Color(0xFFFFD36A), Color(0xFF9E6415))
    }
}

@Composable
private fun WalletPanels(
    coins: Long,
    onNavigate: (String) -> Unit
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        WalletCard(
            modifier = Modifier.weight(1f),
            icon = Icons.Filled.Paid,
            title = "Xcoins",
            amount = NumberFormat.getNumberInstance(Locale.US).format(coins),
            action = "Recharge  ›"
        ) {
            onNavigate("Xcoins")
        }

        WalletCard(
            modifier = Modifier.weight(1f),
            icon = Icons.Filled.Star,
            title = "Diamonds",
            amount = "0",
            action = "Get more  ›"
        ) {
            onNavigate("Diamonds")
        }
    }
}

@Composable
private fun WalletCard(
    modifier: Modifier = Modifier,
    icon: ImageVector,
    title: String,
    amount: String,
    action: String,
    onClick: () -> Unit
) {
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(18.dp))
            .background(
                Brush.linearGradient(
                    listOf(Color(0xFF2D200D), ProfilePanel, Color(0xFF120F0A))
                )
            )
            .border(1.dp, ProfileGold.copy(alpha = 0.24f), RoundedCornerShape(18.dp))
            .clickable(onClick = onClick)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(icon, contentDescription = title, tint = ProfileGold, modifier = Modifier.size(20.dp))
            Spacer(Modifier.width(6.dp))
            Text(title, color = ProfileMuted, fontSize = 13.sp)
        }

        Text(
            amount,
            color = Color.White,
            fontSize = 20.sp,
            fontWeight = FontWeight.Bold
        )

        Text(
            action,
            color = ProfileGold,
            fontSize = 12.sp,
            fontWeight = FontWeight.SemiBold
        )
    }
}

@Composable
private fun SocialStats(onNavigate: (String) -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(18.dp))
            .background(ProfilePanel)
            .border(1.dp, ProfileGold.copy(alpha = 0.16f), RoundedCornerShape(18.dp))
            .padding(vertical = 15.dp),
        horizontalArrangement = Arrangement.SpaceEvenly
    ) {
        StatItem("Following", "0") {
            onNavigate("Following")
        }

        StatItem("Followers", "0") {
            onNavigate("Followers")
        }

        StatItem("Visitors", "0") {
            onNavigate("Visitors")
        }

        StatItem("Gift Gallery", "0") {
            onNavigate("Gift Gallery")
        }
    }
}

@Composable
private fun StatItem(
    label: String,
    value: String,
    onClick: () -> Unit
) {
    Column(
        modifier = Modifier
            .clickable(onClick = onClick)
            .padding(horizontal = 3.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(5.dp)
    ) {
        Text(
            value,
            color = Color.White,
            fontSize = 15.sp,
            fontWeight = FontWeight.Bold
        )

        Text(
            label,
            color = ProfileMuted,
            fontSize = 9.sp,
            textAlign = TextAlign.Center
        )
    }
}

private data class Feature(
    val icon: ImageVector,
    val title: String,
    val subtitle: String
)

@Composable
private fun FeatureGrid(
    onNavigate: (String) -> Unit,
    onOpenVip: () -> Unit,
    onOpenHost: () -> Unit
) {
    val features = listOf(
        Feature(Icons.Filled.Star, "VIP Center", "Exclusive privileges"),
        Feature(Icons.Filled.Mic, "Host Center", "Go live and earn"),
        Feature(Icons.Filled.Favorite, "Relationship", "Your special bond"),
        Feature(Icons.Filled.Store, "Store", "Dress up your style"),
        Feature(Icons.Filled.Backpack, "Backpack", "Items and gifts"),
        Feature(Icons.Filled.SportsEsports, "Game Center", "Play with friends"),
        Feature(Icons.Filled.Casino, "LUDO", "Roll and win"),
        Feature(Icons.Filled.Star, "Weekly Star", "Your weekly rank"),
        Feature(Icons.Filled.Home, "My Room", "Decorate your room"),
        Feature(Icons.Filled.Badge, "My K.K Card", "Share your profile")
    )

    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(
            "FEATURES",
            color = ProfileMuted,
            fontSize = 12.sp,
            fontWeight = FontWeight.Bold
        )

        features.chunked(2).forEach { rowFeatures ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                rowFeatures.forEach { feature ->
                    FeatureCard(
                        feature = feature,
                        modifier = Modifier.weight(1f)
                    ) {
                        when (feature.title) {
                            "VIP Center" -> onOpenVip()
                            "Host Center" -> onOpenHost()
                            else -> onNavigate(feature.title)
                        }
                    }
                }

                if (rowFeatures.size == 1) {
                    Spacer(Modifier.weight(1f))
                }
            }
        }
    }
}

@Composable
private fun FeatureCard(
    feature: Feature,
    modifier: Modifier = Modifier,
    onClick: () -> Unit
) {
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(16.dp))
            .background(
                Brush.linearGradient(
                    listOf(Color(0xFF251A0B), ProfilePanel)
                )
            )
            .border(1.dp, ProfileGold.copy(alpha = 0.18f), RoundedCornerShape(16.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            modifier = Modifier
                .size(38.dp)
                .clip(RoundedCornerShape(12.dp))
                .background(Color(0xFF34240E)),
            contentAlignment = Alignment.Center
        ) {
            Icon(feature.icon, contentDescription = feature.title, tint = ProfileGold, modifier = Modifier.size(21.dp))
        }

        Spacer(Modifier.width(8.dp))

        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(
                feature.title,
                color = Color.White,
                fontSize = 11.sp,
                fontWeight = FontWeight.Bold
            )

            Text(
                feature.subtitle,
                color = ProfileMuted,
                fontSize = 8.sp,
                lineHeight = 11.sp
            )
        }
    }
}

@Composable
private fun LogoutButton(onLogout: () -> Unit) {
    Button(
        onClick = onLogout,
        modifier = Modifier
            .fillMaxWidth()
            .height(50.dp),
        shape = RoundedCornerShape(15.dp),
        colors = ButtonDefaults.buttonColors(
            containerColor = Color(0xFF2A1B08),
            contentColor = ProfileGold
        )
    ) {
        Text(
            "⇥  Log out",
            fontWeight = FontWeight.Bold
        )
    }
}

@Composable
private fun SmallPill(
    text: String,
    onClick: () -> Unit
) {
    Text(
        text = text,
        modifier = Modifier
            .clip(RoundedCornerShape(20.dp))
            .background(Color(0xFF2A1B08))
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 7.dp),
        color = ProfileGold,
        fontSize = 10.sp
    )
}
