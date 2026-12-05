#pragma once

#include "CoreMinimal.h"
#include "KHCastTypes.generated.h"

/** One entry of a character's familyLinks[] in cast_seed.json. */
USTRUCT(BlueprintType)
struct FKHFamilyLink
{
	GENERATED_BODY()

	/** id of the related character. */
	UPROPERTY(BlueprintReadOnly, Category = "Cast")
	FName Id;

	UPROPERTY(BlueprintReadOnly, Category = "Cast")
	FString Relation;

	/** True when the two back each other up in conflicts and gossip (Melanie and Lianna). */
	UPROPERTY(BlueprintReadOnly, Category = "Cast")
	bool bAlliance = false;
};

/** One character from cast_seed.json. Id is the social-graph key; never key anything by Name. */
USTRUCT(BlueprintType)
struct FKHCharacterSeed
{
	GENERATED_BODY()

	UPROPERTY(BlueprintReadOnly, Category = "Cast")
	FName Id;

	UPROPERTY(BlueprintReadOnly, Category = "Cast")
	FString Name;

	/** Set when two characters share a name, e.g. "Rachel (Dustin's crew)". Empty otherwise. */
	UPROPERTY(BlueprintReadOnly, Category = "Cast")
	FString Disambiguation;

	UPROPERTY(BlueprintReadOnly, Category = "Cast")
	FName Group;

	UPROPERTY(BlueprintReadOnly, Category = "Cast")
	bool bIsResident = false;

	/** 1-6 for the six human residents, 0 for everyone else. */
	UPROPERTY(BlueprintReadOnly, Category = "Cast")
	int32 BedroomNumber = 0;

	UPROPERTY(BlueprintReadOnly, Category = "Cast")
	TArray<FKHFamilyLink> FamilyLinks;

	UPROPERTY(BlueprintReadOnly, Category = "Cast")
	FName Archetype;

	/** 0-100. */
	UPROPERTY(BlueprintReadOnly, Category = "Cast")
	float RecklessLevel = 50.f;

	/** 0-100. */
	UPROPERTY(BlueprintReadOnly, Category = "Cast")
	float LoyaltyBaseline = 50.f;

	/** "metahuman" or "quadruped_dog". */
	UPROPERTY(BlueprintReadOnly, Category = "Cast")
	FName Rig;

	/** "hero" (full-fidelity resident rigs, Grizzly) or "variant" (reusable MetaHuman variants). */
	UPROPERTY(BlueprintReadOnly, Category = "Cast")
	FName RigTier;

	/** MetaHuman preset name; empty for Grizzly, who uses RigPreset instead. */
	UPROPERTY(BlueprintReadOnly, Category = "Cast")
	FString MetaHumanPreset;

	UPROPERTY(BlueprintReadOnly, Category = "Cast")
	FString RigPreset;

	UPROPERTY(BlueprintReadOnly, Category = "Cast")
	TArray<FName> Roles;

	/** Name to show in UI and phone threads: uses the disambiguation label when there is one. */
	FString GetDisplayName() const { return Disambiguation.IsEmpty() ? Name : Disambiguation; }
};
