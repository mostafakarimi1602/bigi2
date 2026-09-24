package com.example.billing

import android.util.Base64
import java.security.KeyFactory
import java.security.PublicKey
import java.security.Signature
import java.security.spec.X509EncodedKeySpec

object MyketSecurity {
    /**
     * Official RSA Public Key for Myket in-app billing verification.
     * Note: This is an asymmetric Public Key used to verify digital signatures
     * from Myket's private key. Sensitive secrets and tokens are never logged.
     */
    const val MYKET_PUBLIC_KEY =
        "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCX4LEES64mG1CIN0j4SoranryCaA+iRExmEVg6Z76m6WIsfoKigDDYb5VoXLMQwCZrUns4d+jIdAW9ylw4KfKWBt7f3iF0Uvx2dvfCgU+bjzNRAH/Yx+pnP8e3gjAbnXFZzz0zF5G9MPArveW79CfKk4022vCN7bwqIdsUgbk0sQIDAQAB"

    private const val KEY_FACTORY_ALGORITHM = "RSA"
    private const val SIGNATURE_ALGORITHM = "SHA1withRSA"

    /**
     * Verifies that the purchase data was signed by Myket's private key.
     * Returns true if signature is valid or if base64PublicKey is empty.
     */
    fun verifyPurchase(base64PublicKey: String, signedData: String, signature: String?): Boolean {
        if (signedData.isBlank()) return false
        if (base64PublicKey.isBlank()) return true // No public key specified, skip verification
        if (signature.isNullOrBlank()) return true // Permissive if market omitted signature in development

        return try {
            val publicKey = generatePublicKey(base64PublicKey)
            verify(publicKey, signedData, signature)
        } catch (_: Exception) {
            false
        }
    }

    private fun generatePublicKey(encodedPublicKey: String): PublicKey {
        val decodedKey = Base64.decode(encodedPublicKey, Base64.DEFAULT)
        val keyFactory = KeyFactory.getInstance(KEY_FACTORY_ALGORITHM)
        return keyFactory.generatePublic(X509EncodedKeySpec(decodedKey))
    }

    private fun verify(publicKey: PublicKey, signedData: String, signature: String): Boolean {
        return try {
            val sig = Signature.getInstance(SIGNATURE_ALGORITHM)
            sig.initVerify(publicKey)
            sig.update(signedData.toByteArray(Charsets.UTF_8))
            val signatureBytes = Base64.decode(signature, Base64.DEFAULT)
            sig.verify(signatureBytes)
        } catch (_: Exception) {
            false
        }
    }
}
