#include "SKHCharacterSelect.h"

#include "Styling/CoreStyle.h"
#include "Widgets/Input/SButton.h"
#include "Widgets/Layout/SBorder.h"
#include "Widgets/Layout/SBox.h"
#include "Widgets/Layout/SScrollBox.h"
#include "Widgets/Layout/SWrapBox.h"
#include "Widgets/SBoxPanel.h"
#include "Widgets/Text/STextBlock.h"

#define LOCTEXT_NAMESPACE "KHCharacterSelect"

void SKHCharacterSelect::Construct(const FArguments& InArgs)
{
	OnPicked = InArgs._OnPicked;
	const FName OwnerId = InArgs._HouseOwnerId;

	const TSharedRef<SWrapBox> Cards = SNew(SWrapBox)
		.UseAllottedSize(true)
		.HAlign(HAlign_Center)
		.InnerSlotPadding(FVector2D(16.f, 16.f));

	for (const FKHCharacterSeed& Character : InArgs._Characters)
	{
		// Second line of the card: where they sleep, or that they are a guest.
		FText Detail;
		if (Character.Id == OwnerId)
		{
			Detail = LOCTEXT("Owner", "Owns the house");
		}
		else if (Character.bIsResident)
		{
			Detail = FText::Format(LOCTEXT("Bedroom", "Bedroom {0}"), FText::AsNumber(Character.BedroomNumber));
		}
		else
		{
			Detail = LOCTEXT("Guest", "Friend of the house");
		}

		const FName Id = Character.Id;
		Cards->AddSlot()
		[
			SNew(SBox)
			.WidthOverride(240.f)
			.HeightOverride(120.f)
			[
				SNew(SButton)
				.HAlign(HAlign_Center)
				.VAlign(VAlign_Center)
				.OnClicked_Lambda([this, Id]()
				{
					OnPicked.ExecuteIfBound(Id);
					return FReply::Handled();
				})
				[
					SNew(SVerticalBox)
					+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Center)
					[
						SNew(STextBlock)
						.Text(FText::FromString(Character.GetDisplayName()))
						.Font(FCoreStyle::GetDefaultFontStyle("Bold", 22))
					]
					+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Center).Padding(0.f, 6.f, 0.f, 0.f)
					[
						SNew(STextBlock)
						.Text(Detail)
						.Font(FCoreStyle::GetDefaultFontStyle("Regular", 12))
						.ColorAndOpacity(FLinearColor(1.f, 1.f, 1.f, 0.7f))
					]
				]
			]
		];
	}

	ChildSlot
	[
		SNew(SBorder)
		.BorderImage(FCoreStyle::Get().GetBrush("WhiteBrush"))
		.BorderBackgroundColor(FLinearColor(0.02f, 0.02f, 0.03f, 0.94f))
		.Padding(FMargin(48.f))
		[
			SNew(SVerticalBox)
			+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Center).Padding(0.f, 24.f, 0.f, 8.f)
			[
				SNew(STextBlock)
				.Text(LOCTEXT("Title", "Who are you playing as?"))
				.Font(FCoreStyle::GetDefaultFontStyle("Bold", 40))
			]
			+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Center).Padding(0.f, 0.f, 0.f, 32.f)
			[
				SNew(STextBlock)
				.Text(LOCTEXT("Subtitle", "Everyone else lives their own life around you."))
				.Font(FCoreStyle::GetDefaultFontStyle("Regular", 16))
				.ColorAndOpacity(FLinearColor(1.f, 1.f, 1.f, 0.7f))
			]
			+ SVerticalBox::Slot().FillHeight(1.f)
			[
				SNew(SScrollBox)
				+ SScrollBox::Slot()
				[
					Cards
				]
			]
		]
	];
}

#undef LOCTEXT_NAMESPACE
